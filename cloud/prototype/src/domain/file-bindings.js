import {canonical,exactKeys,fail,isUuid,sha256} from './protocol.js';

export class FileBindings {
 constructor({bindings,metadata,transfers}){this.bindings=bindings;this.metadata=metadata;this.transfers=transfers;}
 async bind(principal,fileId,body){
  exactKeys(body,['operationId','entityId','expectedRevision']);
  if(!isUuid(fileId)||!isUuid(body.operationId)||!isUuid(body.entityId)
   ||!Number.isSafeInteger(body.expectedRevision)||body.expectedRevision<0)fail(400,'invalid_file_binding');
  const input={fileId,operationId:body.operationId,entityId:body.entityId,expectedRevision:body.expectedRevision};
  input.contentHash=await sha256(new TextEncoder().encode(canonical(input)));
  const replay=await this.bindings.replay(principal.accountId,input.operationId,input.contentHash);
  if(replay)return replay;
  const file=await this.metadata.metadata(principal.accountId,fileId);
  if(!file)fail(404,'not_found');
  // This is a new publication: never trust a verified flag without reading the
  // real immutable object. SQL rechecks ownership, metadata and binding after it.
  await this.transfers.verifyCanonical(file);
  return this.bindings.bind(principal.accountId,input,file);
 }
}
