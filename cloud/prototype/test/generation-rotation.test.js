import {env,exports} from 'cloudflare:workers';
import {applyD1Migrations} from 'cloudflare:test';
import {beforeAll,expect,test} from 'vitest';
import {register} from './auth-fixture.js';
import {sha256} from '../src/domain/protocol.js';
import {D1FileTransfers} from '../src/adapters/d1-file-transfers.js';
import {D1FileLifecycle} from '../src/adapters/d1-file-lifecycle.js';
import {changeFileLifecycle} from '../src/domain/file-lifecycle.js';
import {FileTransfers} from '../src/domain/file-transfers.js';
import {R2ObjectStore} from '../src/adapters/r2.js';
const origin='http://localhost:8787',uuid=()=>crypto.randomUUID();
const pdf=new TextEncoder().encode('%PDF-1.7\nSynthetic terminal rotation\n%%EOF\n');
const send=(who,path,body)=>exports.default.fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{Origin:origin,'Content-Type':'application/json',...(who?{Cookie:who.cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
async function user(){
 const email=`${uuid()}@example.invalid`,password='SyntheticRotation92!';
 const reg=await register((path,body)=>send(null,path,body),{name:'Rotation test',email,password});expect(reg.status).toBe(200);await reg.arrayBuffer();
 const login=await send(null,'/api/auth/sign-in/email',{email,password});expect(login.status).toBe(200);const cookie=login.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');await login.arrayBuffer();return{cookie,...await(await send({cookie},'/api/v1/me')).json()};
}
async function reserve(who,{bound=false,upload=false}={}){
 const fileId=uuid(),entityId=bound?uuid():null;
 if(bound)await env.DB.prepare("INSERT INTO cloud_entities(account_id,entity_id,entity_type,version,tombstone,finalized,payload_schema,payload_json) VALUES(?,?,'invoices',1,0,1,1,'{}')").bind(who.accountId,entityId).run();
 const body={operationId:uuid(),files:[{fileId,role:'invoice_pdf',mimeType:'application/pdf',size:pdf.length,sha256:await sha256(pdf),binding:{mode:bound?'existing':'staging',entityId}}]};
 const response=await send(who,'/api/v1/files/reservations',body);expect(response.status).toBe(201);const receipt=await response.json();
 if(upload){const uploaded=await put(who,fileId);expect(uploaded.status).toBe(200);await uploaded.arrayBuffer();}
 const file=await new D1FileTransfers(env.DB).metadata(who.accountId,fileId);return{fileId,body,receipt,file};
}
const put=(who,id)=>exports.default.fetch(`${origin}/api/v1/files/${id}/content`,{method:'PUT',headers:{Origin:origin,Cookie:who.cookie,'Content-Type':'application/pdf','X-Upload-Id':uuid()},body:pdf});
const rotate=(who,f,operationId=uuid(),expectedGenerationId=f.file.generation_id)=>send(who,'/api/v1/files/generations/rotate',{operationId,blobId:f.file.blob_id,expectedGenerationId});
const head=(who,blobId)=>env.DB.prepare('SELECT current_generation_id FROM cloud_file_blobs WHERE account_id=? AND id=?').bind(who.accountId,blobId).first();
async function expire(who,f){await env.DB.prepare('UPDATE cloud_file_assets SET staging_activity_at=1 WHERE account_id=? AND id=?').bind(who.accountId,f.fileId).run();const r=await send(who,'/api/v1/files/staging/expire',{fileIds:[f.fileId]});expect((await r.json()).expired).toEqual([f.fileId]);}
async function trash(who,f,{elapsed=true}={}){const r=await send(who,`/api/v1/files/${f.fileId}/trash`,{operationId:uuid(),expectedRevision:0});expect(r.status).toBe(200);await r.arrayBuffer();if(elapsed)await env.DB.prepare('UPDATE cloud_file_assets SET deleted_at=0,purge_after=604800000 WHERE account_id=? AND id=?').bind(who.accountId,f.fileId).run();}
const counts=async who=>({generations:(await env.DB.prepare('SELECT count(*) n FROM cloud_file_generations WHERE account_id=?').bind(who.accountId).first()).n,jobs:(await env.DB.prepare('SELECT count(*) n FROM cloud_file_generation_purge_jobs WHERE account_id=?').bind(who.accountId).first()).n,receipts:(await env.DB.prepare('SELECT count(*) n FROM cloud_file_generation_rotations WHERE account_id=?').bind(who.accountId).first()).n});
beforeAll(async()=>{await applyD1Migrations(env.DB,env.TEST_MIGRATIONS);});

test('terminal rotation atomically retires the old key and routes only new reservations to an independently verified generation',async()=>{
 const who=await user(),old=await reserve(who,{upload:true});await expire(who,old);const operationId=uuid(),prepared=await rotate(who,old,operationId);expect(prepared.status).toBe(200);const receipt=await prepared.json();
 expect(receipt).toMatchObject({operationId,blobId:old.file.blob_id,oldGenerationId:old.file.generation_id,status:'prepared'});
 const job=await env.DB.prepare('SELECT * FROM cloud_file_generation_purge_jobs WHERE account_id=?').bind(who.accountId).first();expect(job.object_key).toBe(old.file.object_key);expect(JSON.stringify(receipt)).not.toContain(job.object_key);
 expect((await head(who,old.file.blob_id)).current_generation_id).toBe(receipt.newGenerationId);
 expect((await env.DB.prepare('SELECT status FROM cloud_file_generations WHERE account_id=? AND id=?').bind(who.accountId,old.file.generation_id).first()).status).toBe('retired');
 expect(new Uint8Array(await(await env.FILES.get(old.file.object_key)).arrayBuffer())).toEqual(pdf);
 expect(await(await rotate(who,old,operationId)).json()).toEqual(receipt);expect(await counts(who)).toEqual({generations:2,jobs:1,receipts:1});
 expect((await rotate(who,old,operationId,receipt.newGenerationId)).status).toBe(409);
 expect(await(await send(who,'/api/v1/files/reservations',old.body)).json()).toEqual(old.receipt);
 const fresh=await reserve(who,{bound:true});expect(fresh.receipt.files[0].blobId).toBe(old.file.blob_id);expect(fresh.file.generation_id).toBe(receipt.newGenerationId);expect(fresh.file.object_key).not.toBe(old.file.object_key);
 expect((await send(who,`/api/v1/files/${fresh.fileId}`)).status).toBe(404);
 const uploaded=await put(who,fresh.fileId);expect(uploaded.status).toBe(200);await uploaded.arrayBuffer();
 const bad=pdf.slice();bad[12]^=1;await env.FILES.put(old.file.object_key,bad);
 expect(new Uint8Array(await(await send(who,`/api/v1/files/${fresh.fileId}`)).arrayBuffer())).toEqual(pdf);
});

test('every shared reference must be explicitly terminal and NULL trash deadlines fail closed',async()=>{
 const who=await user(),a=await reserve(who),b=await reserve(who);await expire(who,a);
 expect((await rotate(who,a)).status).toBe(409);expect(await counts(who)).toEqual({generations:1,jobs:0,receipts:0});
 await expire(who,b);expect((await rotate(who,a)).status).toBe(200);
 const other=await user(),bound=await reserve(other,{bound:true,upload:true});
 expect((await rotate(other,bound)).status).toBe(409);await trash(other,bound,{elapsed:false});expect((await rotate(other,bound)).status).toBe(409);
 await env.DB.prepare('UPDATE cloud_file_assets SET purge_after=NULL WHERE account_id=? AND id=?').bind(other.accountId,bound.fileId).run();
 expect((await rotate(other,bound)).status).toBe(409);expect(await counts(other)).toEqual({generations:1,jobs:0,receipts:0});
 await env.DB.prepare('UPDATE cloud_file_assets SET deleted_at=0,purge_after=604800000 WHERE account_id=? AND id=?').bind(other.accountId,bound.fileId).run();expect((await rotate(other,bound)).status).toBe(200);
});

test('concurrent rotations have one CAS winner and no partial loser receipt or generation',async()=>{
 const who=await user(),f=await reserve(who);await expire(who,f);
 const results=await Promise.all([rotate(who,f),rotate(who,f)]);expect(results.map(r=>r.status).sort()).toEqual([200,409]);expect(await counts(who)).toEqual({generations:2,jobs:1,receipts:1});
});

test('active upload lease protects terminal trash and late old operations cannot publish after retirement',async()=>{
 const who=await user(),f=await reserve(who,{bound:true,upload:true}),repo=new D1FileTransfers(env.DB),attempt=await repo.begin(who.accountId,f.file,uuid());await trash(who,f);
 expect((await rotate(who,f)).status).toBe(409);await env.DB.prepare('UPDATE cloud_file_uploads SET lease_until=0 WHERE account_id=? AND id=?').bind(who.accountId,attempt.id).run();
 expect((await rotate(who,f)).status).toBe(200);
 await expect(repo.assertLease(who.accountId,attempt)).rejects.toMatchObject({status:409});await expect(repo.finish(who.accountId,attempt)).rejects.toMatchObject({status:409});await expect(repo.begin(who.accountId,f.file,uuid())).rejects.toMatchObject({status:409});
 expect((await send(who,`/api/v1/files/${f.fileId}/restore`,{operationId:uuid(),expectedRevision:1})).status).toBe(409);
 expect((await env.DB.prepare('SELECT status FROM cloud_file_assets WHERE account_id=? AND id=?').bind(who.accountId,f.fileId).first()).status).toBe('deleted');
});

test('reservation racing rotation is pinned either before the blocked transition or after its new head',async()=>{
 const who=await user(),old=await reserve(who);await expire(who,old);
 const [prepared,fresh]=await Promise.all([rotate(who,old),reserve(who)]);
 expect([200,409]).toContain(prepared.status);const h=(await head(who,old.file.blob_id)).current_generation_id;
 expect(fresh.file.generation_id).toBe(h);
 if(prepared.status===409){expect(h).toBe(old.file.generation_id);expect(await counts(who)).toEqual({generations:1,jobs:0,receipts:0});}
 else{expect(h).not.toBe(old.file.generation_id);expect(await counts(who)).toEqual({generations:2,jobs:1,receipts:1});}
});

test('expired restore racing rotation cannot resurrect bytes or free a historical slot',async()=>{
 const who=await user(),f=await reserve(who,{bound:true,upload:true});await trash(who,f);
 const actions=(await env.DB.prepare('SELECT receipt_json FROM cloud_file_actions WHERE account_id=?').bind(who.accountId).all()).results;
 const [restored,prepared]=await Promise.all([send(who,`/api/v1/files/${f.fileId}/restore`,{operationId:uuid(),expectedRevision:1}),rotate(who,f)]);
 expect(restored.status).toBe(409);expect(prepared.status).toBe(200);
 expect((await env.DB.prepare('SELECT receipt_json FROM cloud_file_actions WHERE account_id=?').bind(who.accountId).all()).results).toEqual(actions);
 const response=await send(who,'/api/v1/files/reservations',{operationId:uuid(),files:[{...f.body.files[0],fileId:uuid()}]});expect(response.status).toBe(409);
});

test('account ownership immutable purge jobs and irreversible retired generations are enforced',async()=>{
 const who=await user(),other=await user(),f=await reserve(who);await expire(who,f);expect((await rotate(other,f)).status).toBe(404);
 expect((await rotate(who,f,uuid(),uuid())).status).toBe(409);const prepared=await rotate(who,f);expect(prepared.status).toBe(200);const receipt=await prepared.json();
 for(const statement of [
  env.DB.prepare("UPDATE cloud_file_generations SET status='verified' WHERE account_id=? AND id=?").bind(who.accountId,f.file.generation_id),
  env.DB.prepare('UPDATE cloud_file_blobs SET current_generation_id=? WHERE account_id=? AND id=?').bind(f.file.generation_id,who.accountId,f.file.blob_id),
  env.DB.prepare('UPDATE cloud_file_generation_purge_jobs SET object_key=? WHERE account_id=?').bind(`${who.accountId}/${uuid()}`,who.accountId),
  env.DB.prepare('DELETE FROM cloud_file_generation_purge_jobs WHERE account_id=?').bind(who.accountId),
  env.DB.prepare('INSERT INTO cloud_file_generation_purge_jobs(account_id,generation_id,blob_id,object_key) VALUES(?,?,?,?)').bind(who.accountId,receipt.newGenerationId,f.file.blob_id,`${who.accountId}/${uuid()}`),
 ])await expect(statement.run()).rejects.toThrow();
});

test('a restore checked before its retention deadline cannot publish after retirement wins',async()=>{
 const who=await user(),f=await reserve(who,{bound:true,upload:true});await trash(who,f,{elapsed:false});
 const verifier=new FileTransfers({objects:new R2ObjectStore(env.FILES)});
 await expect(changeFileLifecycle(who,f.fileId,'restore',{operationId:uuid(),expectedRevision:1},new D1FileLifecycle(env.DB),{verifyCanonical:async observed=>{
  await verifier.verifyCanonical(observed);
  // Deterministic interleaving: the retention window elapses while the read is
  // in flight, then the atomic retirement finishes before restore's CAS.
  await env.DB.prepare('UPDATE cloud_file_assets SET deleted_at=0,purge_after=604800000 WHERE account_id=? AND id=?').bind(who.accountId,f.fileId).run();
  const prepared=await rotate(who,f);expect(prepared.status).toBe(200);await prepared.arrayBuffer();
 }})).rejects.toMatchObject({status:409});
 expect((await env.DB.prepare('SELECT status,revision FROM cloud_file_assets WHERE account_id=? AND id=?').bind(who.accountId,f.fileId).first())).toEqual({status:'deleted',revision:1});
 expect((await env.DB.prepare('SELECT count(*) n FROM cloud_file_actions WHERE account_id=?').bind(who.accountId).first()).n).toBe(1);
});
