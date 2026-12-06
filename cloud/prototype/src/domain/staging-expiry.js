import {exactKeys,fail,isUuid} from './protocol.js';
export async function expireStaging(principal,body,repository){
 exactKeys(body,['fileIds']);
 if(!Array.isArray(body.fileIds)||body.fileIds.length<1||body.fileIds.length>50
  ||body.fileIds.some(id=>!isUuid(id))||new Set(body.fileIds).size!==body.fileIds.length)fail(400,'invalid_staging_expiry');
 return repository.expire(principal.accountId,body.fileIds);
}
