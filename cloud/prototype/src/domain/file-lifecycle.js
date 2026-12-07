import {canonical,exactKeys,fail,isUuid,sha256} from './protocol.js';

export async function changeFileLifecycle(principal,fileId,action,body,repository,verifier){
 exactKeys(body,['operationId','expectedRevision']);
 if(!isUuid(fileId)||!isUuid(body.operationId)||!['trash','restore'].includes(action)
  ||!Number.isSafeInteger(body.expectedRevision)||body.expectedRevision<0)fail(400,'invalid_file_action');
 const input={fileId,action,operationId:body.operationId,expectedRevision:body.expectedRevision};
 input.contentHash=await sha256(new TextEncoder().encode(canonical(input)));
 const replay=await repository.replay(principal.accountId,input.operationId,input.contentHash);
 if(replay)return replay;
 let file=null;
 if(action==='restore'){
  file=await repository.restoreMetadata(principal.accountId,fileId);
  if(!file)fail(404,'not_found');
  await verifier.verifyCanonical(file);
 }
 return repository.apply(principal.accountId,input,file);
}
