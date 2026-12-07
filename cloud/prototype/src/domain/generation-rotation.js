import {canonical,exactKeys,fail,isUuid,sha256} from './protocol.js';
export async function prepareGenerationRotation(principal,body,repository){
 exactKeys(body,['operationId','blobId','expectedGenerationId']);
 if(!isUuid(body.operationId)||!isUuid(body.blobId)||!isUuid(body.expectedGenerationId))fail(400,'invalid_generation_rotation');
 return repository.prepare(principal.accountId,{...body,contentHash:await sha256(new TextEncoder().encode(canonical(body)))});
}
