import {fail} from '../domain/protocol.js';

export class D1GenerationPurge {
 constructor(database){this.database=database;}
 async claim(accountId,generationId){
  const token=crypto.randomUUID();
  const results=await this.database.batch([
   this.database.prepare('INSERT INTO cloud_file_generation_purge_claims(account_id,generation_id) SELECT account_id,generation_id FROM cloud_generation_purge_eligible WHERE account_id=? AND generation_id=? ON CONFLICT(account_id,generation_id) DO NOTHING').bind(accountId,generationId),
   this.database.prepare("UPDATE cloud_file_generation_purge_claims SET status='claimed',claim_generation=claim_generation+1,claim_token=?,claim_until=unixepoch()*1000+30000,updated_at=unixepoch()*1000 WHERE account_id=? AND generation_id=? AND (status!='claimed' OR claim_until<=unixepoch()*1000) AND EXISTS(SELECT 1 FROM cloud_generation_purge_eligible e WHERE e.account_id=cloud_file_generation_purge_claims.account_id AND e.generation_id=cloud_file_generation_purge_claims.generation_id)").bind(token,accountId,generationId),
   this.database.prepare("SELECT s.*,e.blob_id,e.object_key FROM cloud_file_generation_purge_claims s JOIN cloud_generation_purge_eligible e ON e.account_id=s.account_id AND e.generation_id=s.generation_id WHERE s.account_id=? AND s.generation_id=? AND s.status='claimed' AND s.claim_token=?").bind(accountId,generationId,token),
  ]);
  return results[2].results[0]??null;
 }
 async assertClaim(accountId,claim){
  const row=await this.database.prepare("SELECT s.generation_id FROM cloud_file_generation_purge_claims s JOIN cloud_generation_purge_eligible e ON e.account_id=s.account_id AND e.generation_id=s.generation_id WHERE s.account_id=? AND s.generation_id=? AND s.status='claimed' AND s.claim_token=? AND s.claim_generation=? AND s.claim_until>unixepoch()*1000 AND e.object_key=?")
   .bind(accountId,claim.generation_id,claim.claim_token,claim.claim_generation,claim.object_key).first();
  if(!row)fail(409,'purge_claim_stale');
 }
 async confirm(accountId,claim){
  const result=await this.database.prepare("UPDATE cloud_file_generation_purge_claims SET status='confirmed',claim_token=NULL,claim_until=NULL,confirmed_at=unixepoch()*1000,updated_at=unixepoch()*1000 WHERE account_id=? AND generation_id=? AND status='claimed' AND claim_token=? AND claim_generation=? AND claim_until>unixepoch()*1000 AND EXISTS(SELECT 1 FROM cloud_generation_purge_eligible e WHERE e.account_id=cloud_file_generation_purge_claims.account_id AND e.generation_id=cloud_file_generation_purge_claims.generation_id AND e.object_key=?) RETURNING generation_id")
   .bind(accountId,claim.generation_id,claim.claim_token,claim.claim_generation,claim.object_key).all();
  return result.results.length===1;
 }
 async release(accountId,claim){
  const result=await this.database.prepare("UPDATE cloud_file_generation_purge_claims SET status='pending',claim_token=NULL,claim_until=NULL,updated_at=unixepoch()*1000 WHERE account_id=? AND generation_id=? AND status='claimed' AND claim_token=? AND claim_generation=? RETURNING generation_id")
   .bind(accountId,claim.generation_id,claim.claim_token,claim.claim_generation).all();
  return result.results.length===1;
 }
}
