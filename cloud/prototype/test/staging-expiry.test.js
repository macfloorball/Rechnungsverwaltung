import {env,exports} from 'cloudflare:workers';
import {applyD1Migrations} from 'cloudflare:test';
import {beforeAll,expect,test} from 'vitest';
import {register} from './auth-fixture.js';
import {sha256} from '../src/domain/protocol.js';
import {D1FileTransfers} from '../src/adapters/d1-file-transfers.js';
const origin='http://localhost:8787',uuid=()=>crypto.randomUUID();
const pdf=new TextEncoder().encode('%PDF-1.7\nSynthetic staging expiry\n%%EOF\n');
const send=(who,path,body)=>exports.default.fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{Origin:origin,'Content-Type':'application/json',...(who?{Cookie:who.cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
async function user(){
 const email=`${uuid()}@example.invalid`,password='SyntheticExpiry92!';
 const reg=await register((path,body)=>send(null,path,body),{name:'Expiry test',email,password});expect(reg.status).toBe(200);await reg.arrayBuffer();
 const login=await send(null,'/api/auth/sign-in/email',{email,password});expect(login.status).toBe(200);
 const cookie=login.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');await login.arrayBuffer();
 return{cookie,...await(await send({cookie},'/api/v1/me')).json()};
}
async function staging(who,{upload=false,legacy=false}={}){
 const fileId=uuid(),reservation={operationId:uuid(),files:[{fileId,role:'invoice_pdf',mimeType:'application/pdf',size:pdf.length,sha256:await sha256(pdf),binding:{mode:'staging',entityId:null}}]};
 const reserved=await send(who,'/api/v1/files/reservations',reservation);expect(reserved.status).toBe(201);const receipt=await reserved.json();
 const uploadId=uuid();if(upload){const response=await put(who,fileId,uploadId);expect(response.status).toBe(200);await response.arrayBuffer();}
 const repo=new D1FileTransfers(env.DB),file=legacy?await env.DB.prepare("SELECT f.*,b.object_key FROM cloud_file_assets f JOIN cloud_file_blobs b ON b.account_id=f.account_id AND b.id=f.blob_id WHERE f.account_id=? AND f.id=?").bind(who.accountId,fileId).first():await repo.metadata(who.accountId,fileId);return{fileId,file,repo,uploadId,reservation,receipt};
}
const put=(who,id,uploadId)=>exports.default.fetch(`${origin}/api/v1/files/${id}/content`,{method:'PUT',headers:{Origin:origin,Cookie:who.cookie,'Content-Type':'application/pdf','X-Upload-Id':uploadId},body:pdf});
const expire=(who,ids)=>send(who,'/api/v1/files/staging/expire',{fileIds:ids});
const age=(who,id)=>env.DB.prepare('UPDATE cloud_file_assets SET staging_activity_at=1 WHERE account_id=? AND id=?').bind(who.accountId,id).run();
const row=(who,id)=>env.DB.prepare('SELECT * FROM cloud_file_assets WHERE account_id=? AND id=?').bind(who.accountId,id).first();
async function target(who){const id=uuid();await env.DB.prepare("INSERT INTO cloud_entities(account_id,entity_id,entity_type,version,tombstone,finalized,payload_schema,payload_json) VALUES(?,?,'invoices',1,0,1,1,'{}')").bind(who.accountId,id).run();return id;}
let legacy;
beforeAll(async()=>{
 await applyD1Migrations(env.DB,env.TEST_MIGRATIONS.slice(0,9));
 const who=await user(),s=await staging(who,{legacy:true});
 await env.DB.prepare('UPDATE cloud_file_assets SET created_at=1,updated_at=2 WHERE account_id=? AND id=?').bind(who.accountId,s.fileId).run();
 await env.DB.prepare("INSERT INTO cloud_file_uploads(account_id,id,file_id,blob_id,lease_token,temp_key,status,lease_until,created_at,updated_at) VALUES(?,?,?,?,?,?,'failed',0,3,7)")
  .bind(who.accountId,s.uploadId,s.fileId,s.file.blob_id,uuid(),`_tmp/${who.accountId}/${uuid()}`).run();
 // Attempt updated_at is current (including cleanup bookkeeping); it must not
 // outweigh the legacy upload's real accepted-activity timestamps.
 legacy={who,s};
 await applyD1Migrations(env.DB,env.TEST_MIGRATIONS.slice(9));
});

test('legacy backfill and seven-day expiry are bounded account scoped and idempotent without another trash period',async()=>{
 expect((await row(legacy.who,legacy.s.fileId)).staging_activity_at).toBe(7);
 const who=await user(),other=await user(),old=await staging(who),recent=await staging(who),foreign=await staging(other);
 await env.DB.prepare('UPDATE cloud_file_assets SET staging_activity_at=unixepoch()*1000-604800000 WHERE account_id=? AND id=?').bind(who.accountId,old.fileId).run();
 const result=await(await expire(who,[old.fileId,recent.fileId,foreign.fileId])).json();expect(result).toEqual({expired:[old.fileId],skipped:[recent.fileId,foreign.fileId]});
 const expired=await row(who,old.fileId);expect(expired).toMatchObject({status:'reserved',binding_state:'staged',revision:1,deleted_at:null,purge_after:null});
 expect(await(await expire(who,[old.fileId])).json()).toEqual({expired:[old.fileId],skipped:[]});expect(await row(who,old.fileId)).toEqual(expired);
 const ids=Array.from({length:50},uuid);expect((await expire(who,ids)).status).toBe(200);expect((await expire(who,[...ids,uuid()])).status).toBe(400);
});

test('accepted begin retry and finish refresh activity while failure GET cleanup and completed replay do not',async()=>{
 const who=await user(),s=await staging(who);await age(who,s.fileId);
 const first=await s.repo.begin(who.accountId,s.file,uuid());expect((await row(who,s.fileId)).staging_activity_at).toBeGreaterThan(1);
 await age(who,s.fileId);await s.repo.fail(who.accountId,first);expect((await row(who,s.fileId)).staging_activity_at).toBe(1);
 const retry=await s.repo.begin(who.accountId,s.file,first.id);expect((await row(who,s.fileId)).staging_activity_at).toBeGreaterThan(1);await s.repo.fail(who.accountId,retry);
 const finishing=await s.repo.begin(who.accountId,s.file,uuid());await env.FILES.put(s.file.object_key,pdf);await age(who,s.fileId);
 await s.repo.finish(who.accountId,finishing);expect((await row(who,s.fileId)).staging_activity_at).toBeGreaterThan(1);
 await age(who,s.fileId);const uploaded=await put(who,s.fileId,s.uploadId);expect(uploaded.status).toBe(200);await uploaded.arrayBuffer();expect((await row(who,s.fileId)).staging_activity_at).toBeGreaterThan(1);
 await age(who,s.fileId);const replay=await put(who,s.fileId,s.uploadId);expect(replay.status).toBe(200);await replay.arrayBuffer();
 expect((await send(who,`/api/v1/files/${s.fileId}`)).status).toBe(404);
 const cleanup=await send(who,`/api/v1/files/${s.fileId}/cleanup`,{uploadId:s.uploadId});expect(cleanup.status).toBe(200);await cleanup.arrayBuffer();
 expect((await row(who,s.fileId)).staging_activity_at).toBe(1);
});

test('active lease prevents expiry and expired identities reject late finish retry recover and bind',async()=>{
 const who=await user(),s=await staging(who),attempt=await s.repo.begin(who.accountId,s.file,s.uploadId);await age(who,s.fileId);
 expect((await(await expire(who,[s.fileId])).json()).skipped).toEqual([s.fileId]);
 await env.DB.prepare('UPDATE cloud_file_uploads SET lease_until=0 WHERE account_id=? AND id=?').bind(who.accountId,attempt.id).run();
 expect((await(await expire(who,[s.fileId])).json()).expired).toEqual([s.fileId]);
 // A previously queued R2 write may still finish; the SQL publication gates
 // must reject it without deleting or trusting those bytes.
 await env.FILES.put(s.file.object_key,pdf);
 await expect(s.repo.assertLease(who.accountId,attempt)).rejects.toMatchObject({status:409});
 await expect(s.repo.finish(who.accountId,attempt)).rejects.toMatchObject({status:409});
 await expect(s.repo.begin(who.accountId,s.file,attempt.id)).rejects.toMatchObject({status:409});
 await expect(env.DB.prepare("UPDATE cloud_file_uploads SET status='active',lease_token=? WHERE account_id=? AND id=?").bind(uuid(),who.accountId,attempt.id).run()).rejects.toThrow();
 expect((await send(who,`/api/v1/files/${s.fileId}/recover`,{uploadId:attempt.id})).status).toBe(409);
 expect((await send(who,`/api/v1/files/${s.fileId}/bind`,{operationId:uuid(),entityId:await target(who),expectedRevision:1})).status).toBe(409);
 expect(new Uint8Array(await(await env.FILES.get(s.file.object_key)).arrayBuffer())).toEqual(pdf);
 expect((await row(who,s.fileId)).binding_state).toBe('staged');
});

test('binding versus expiry has one atomic winner',async()=>{
 const who=await user(),s=await staging(who,{upload:true}),entityId=await target(who);await age(who,s.fileId);
 const [bound,expired]=await Promise.all([send(who,`/api/v1/files/${s.fileId}/bind`,{operationId:uuid(),entityId,expectedRevision:0}),expire(who,[s.fileId])]);
 const result=await expired.json(),asset=await row(who,s.fileId);
 expect(Number(bound.status===200)+Number(result.expired.includes(s.fileId))).toBe(1);expect(asset.revision).toBe(1);
 expect(asset.binding_state).toBe(bound.status===200?'bound':'staged');
});

test('upload begin versus expiry has one winner and immutable expiry cannot be refreshed',async()=>{
 const who=await user(),s=await staging(who);await age(who,s.fileId);
 const [begun,response]=await Promise.all([s.repo.begin(who.accountId,s.file,s.uploadId).then(value=>({value}),error=>({error})),expire(who,[s.fileId])]);
 const result=await response.json();expect(Number(Boolean(begun.value))+Number(result.expired.includes(s.fileId))).toBe(1);
 if(begun.value){await s.repo.fail(who.accountId,begun.value);await age(who,s.fileId);expect((await(await expire(who,[s.fileId])).json()).expired).toEqual([s.fileId]);}
 await expect(env.DB.prepare('UPDATE cloud_file_assets SET staging_activity_at=unixepoch()*1000 WHERE account_id=? AND id=?').bind(who.accountId,s.fileId).run()).rejects.toThrow();
 await expect(env.DB.prepare('UPDATE cloud_file_staging_expirations SET expired_at=0 WHERE account_id=? AND file_id=?').bind(who.accountId,s.fileId).run()).rejects.toThrow();
 await expect(env.DB.prepare('DELETE FROM cloud_file_staging_expirations WHERE account_id=? AND file_id=?').bind(who.accountId,s.fileId).run()).rejects.toThrow();
});

test('expired staging preserves shared bytes bound files and historical receipts',async()=>{
 const who=await user(),bound=await staging(who,{upload:true}),entityId=await target(who);
 const binding=await send(who,`/api/v1/files/${bound.fileId}/bind`,{operationId:uuid(),entityId,expectedRevision:0});expect(binding.status).toBe(200);await binding.arrayBuffer();
 const s=await staging(who,{upload:true});await age(who,s.fileId);
 const blobs=(await env.DB.prepare('SELECT * FROM cloud_file_blobs WHERE account_id=?').bind(who.accountId).all()).results;
 const result=await(await expire(who,[s.fileId,bound.fileId])).json();expect(result).toEqual({expired:[s.fileId],skipped:[bound.fileId]});
 expect(await(await send(who,'/api/v1/files/reservations',s.reservation)).json()).toEqual(s.receipt);
 expect((await put(who,s.fileId,s.uploadId)).status).toBe(409);
 expect((await send(who,`/api/v1/files/${s.fileId}/bind`,{operationId:uuid(),entityId:await target(who),expectedRevision:1})).status).toBe(409);
 expect(new Uint8Array(await(await send(who,`/api/v1/files/${bound.fileId}`)).arrayBuffer())).toEqual(pdf);
 expect((await env.DB.prepare('SELECT * FROM cloud_file_blobs WHERE account_id=?').bind(who.accountId).all()).results).toEqual(blobs);
 expect((await row(who,bound.fileId)).revision).toBe(1);
});
