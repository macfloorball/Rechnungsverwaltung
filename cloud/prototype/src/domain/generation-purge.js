import {exactKeys,fail,isUuid} from './protocol.js';

export class GenerationPurge {
 constructor({repository,objects}){this.repository=repository;this.objects=objects;}
 async cleanup(principal,body){
  exactKeys(body,['generationIds']);
  const ids=body.generationIds;
  if(!Array.isArray(ids)||ids.length<1||ids.length>10||ids.some(id=>!isUuid(id))||new Set(ids).size!==ids.length)fail(400,'invalid_generation_cleanup');
  const result={processed:[],confirmed:[],pending:[],skipped:[]};
  for(const id of ids){
   const claim=await this.repository.claim(principal.accountId,id);
   if(!claim){result.skipped.push(id);continue;}
   result.processed.push(id);
   try{
    await this.repository.assertClaim(principal.accountId,claim);
    await this.objects.delete(claim.object_key);
    // Undefined or an exception is not evidence that the object is absent.
    if(await this.objects.head(claim.object_key)!==null)fail(409,'purge_pending');
    if(await this.repository.confirm(principal.accountId,claim))result.confirmed.push(id);
    else{await this.repository.release(principal.accountId,claim);result.pending.push(id);}
   }catch(error){
    await this.repository.release(principal.accountId,claim).catch(()=>{});
    throw error;
   }
  }
  // Confirmation describes this bounded observation, not writer quiescence.
  return result;
 }
}
