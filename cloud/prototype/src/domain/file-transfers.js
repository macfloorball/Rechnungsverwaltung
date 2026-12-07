import { fail, isUuid } from "./protocol.js";
import { readVerified } from "./file-content.js";

export class FileTransfers {
  constructor({transfers,reservations,objects}) {this.transfers=transfers;this.reservations=reservations;this.objects=objects;}
  async verifyCanonical(file) {
    const stored=await this.objects.get(file.object_key);
    if(!stored)fail(409,"canonical_missing");
    try {return await readVerified(stored.body,file);}
    catch {fail(409,"canonical_invalid");}
  }
  async upload(principal,fileId,uploadId,request) {
    if(!isUuid(fileId)||!isUuid(uploadId))fail(400,"invalid_upload_id");
    const file=await this.transfers.metadata(principal.accountId,fileId);
    if(!file)fail(404,"not_found");
    if(request.headers.get("Content-Type")?.split(";")[0].trim()!==file.mime_type)fail(415,"file_type_mismatch");
    const length=request.headers.get("Content-Length");
    if(length!==null){
      if(!/^[0-9]+$/.test(length)||!Number.isSafeInteger(Number(length)))fail(400,"file_size_mismatch");
      if(Number(length)>file.size)fail(413,"file_size_mismatch");
      if(Number(length)!==file.size)fail(400,"file_size_mismatch");
    }
    const attempt=await this.transfers.begin(principal.accountId,file,uploadId);
    let tempWritten=false;
    try {
      // Input is read incrementally with an exact immutable size/hash bound.
      // At most the accepted 10 MB (images 2 MB) is materialized for validation.
      const bytes=await readVerified(request.body,file);
      if(attempt.replay){await this.verifyCanonical(file);return JSON.parse(attempt.receipt_json);}
      await this.transfers.assertLease(principal.accountId,attempt);
      tempWritten=true;await this.objects.put(attempt.temp_key,bytes,file.mime_type,file.sha256);
      await this.transfers.assertLease(principal.accountId,attempt);
      // Only already validated bytes can ever reach the immutable shared key.
      // A stale request cannot overwrite another attempt's canonical object.
      await this.objects.createIfAbsent(file.object_key,bytes,file.mime_type,file.sha256);
      await this.verifyCanonical(file); // includes an existing-key conditional miss
      return await this.transfers.finish(principal.accountId,attempt);
    }catch(error){
      if(!attempt.replay)await this.transfers.fail(principal.accountId,attempt).catch(()=>{});
      throw error;
    }finally{
      // Re-arm even if an earlier cleanup observed absence before this writer
      // finished. Durable history is retained, including after confirmation.
      if(tempWritten){
        await this.transfers.armCleanup(principal.accountId,attempt).catch(()=>{});
        await this.cleanup(principal,fileId,uploadId,null,attempt.lease_token).catch(()=>{});
      }
    }
  }
  async recover(principal,fileId,uploadId) {
    if(!isUuid(fileId)||!isUuid(uploadId))fail(400,"invalid_upload_id");
    const file=await this.transfers.metadata(principal.accountId,fileId);
    if(!file)fail(404,"not_found");
    const attempt=await this.transfers.begin(principal.accountId,file,uploadId);
    try{
      await this.verifyCanonical(file);
      if(attempt.replay)return JSON.parse(attempt.receipt_json);
      await this.transfers.assertLease(principal.accountId,attempt);
      return await this.transfers.finish(principal.accountId,attempt);
    }catch(error){
      if(!attempt.replay)await this.transfers.fail(principal.accountId,attempt).catch(()=>{});
      throw error;
    }finally{
      await this.cleanup(principal,fileId,uploadId,null,attempt.lease_token).catch(()=>{});
    }
  }
  async cleanup(principal,fileId,uploadId,after=null,onlyToken=null) {
    if(!isUuid(fileId)||!isUuid(uploadId)||(after!==null&&!isUuid(after)))fail(400,"invalid_upload_id");
    const found=await this.transfers.attemptHistory(principal.accountId,fileId,uploadId,after,onlyToken);
    const rows=found.slice(0,10),hasMore=found.length>10;
    let confirmed=0;
    for(const history of rows){
      // Keys are server-generated immutable history, never supplied by a caller.
      if(!history.temp_key.startsWith(`_tmp/${principal.accountId}/`))fail(409,"cleanup_key_invalid");
      const claimed=await this.transfers.claimCleanup(principal.accountId,history);
      if(!claimed)continue;
      try{
        await this.objects.delete(claimed.temp_key);
        if(await this.objects.head(claimed.temp_key))fail(409,"cleanup_pending");
        if(await this.transfers.confirmCleanup(principal.accountId,claimed))confirmed++;
      }catch(error){
        await this.transfers.releaseCleanup(principal.accountId,claimed).catch(()=>{});throw error;
      }
    }
    return {uploadId,batchConfirmed:confirmed===rows.length,inspected:rows.length,confirmed,
      hasMore,nextCursor:hasMore?rows.at(-1).lease_token:null};
  }
  async download(principal,fileId) {
    if(!isUuid(fileId))fail(404,"not_found");
    const file=await this.reservations.findAvailable(principal.accountId,fileId);
    if(!file)fail(404,"not_found");
    const bytes=await this.verifyCanonical(file);
    return {bytes,mimeType:file.mime_type,sha256:file.sha256};
  }
}
