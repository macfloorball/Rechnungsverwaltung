import {canonical,exactKeys,fail,isUuid,sha256} from './protocol.js';

export async function changeFileLifecycle(principal,fileId,action,body,repository){
 exactKeys(body,['operationId','expectedRevision']);
 if(!isUuid(fileId)||!isUuid(body.operationId)||!['trash','restore'].includes(action)
  ||!Number.isSafeInteger(body.expectedRevision)||body.expectedRevision<0)fail(400,'invalid_file_action');
 const input={fileId,action,operationId:body.operationId,expectedRevision:body.expectedRevision};
 return repository.apply(principal.accountId,{...input,contentHash:await sha256(new TextEncoder().encode(canonical(input)))});
}
