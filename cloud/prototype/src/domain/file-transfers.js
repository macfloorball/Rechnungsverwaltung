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
      // Never delete a canonical/shared key, including after a late lease error.
      if(tempWritten)await this.objects.delete(attempt.temp_key).catch(()=>{});
    }
  }
  async download(principal,fileId) {
    if(!isUuid(fileId))fail(404,"not_found");
    const file=await this.reservations.findAvailable(principal.accountId,fileId);
    if(!file)fail(404,"not_found");
    const bytes=await this.verifyCanonical(file);
    return {bytes,mimeType:file.mime_type,sha256:file.sha256};
  }
}
