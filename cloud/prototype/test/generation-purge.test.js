import {env,exports} from 'cloudflare:workers';
import {applyD1Migrations} from 'cloudflare:test';
import {beforeAll,expect,test} from 'vitest';
import {register} from './auth-fixture.js';
import {sha256} from '../src/domain/protocol.js';
import {D1FileTransfers} from '../src/adapters/d1-file-transfers.js';
import {D1GenerationPurge} from '../src/adapters/d1-generation-purge.js';
import {GenerationPurge} from '../src/domain/generation-purge.js';
import {R2ObjectStore} from '../src/adapters/r2.js';
const origin='http://localhost:8787',uuid=()=>crypto.randomUUID();
const pdf=new TextEncoder().encode('%PDF-1.7\nSynthetic physical purge\n%%EOF\n');
const send=(who,path,body)=>exports.default.fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{Origin:origin,'Content-Type':'application/json',...(who?{Cookie:who.cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
async function user(){
 const email=`${uuid()}@example.invalid`,password='SyntheticPurge92!';
 const reg=await register((path,body)=>send(null,path,body),{name:'Purge test',email,password});expect(reg.status).toBe(200);await reg.arrayBuffer();
 const login=await send(null,'/api/auth/sign-in/email',{email,password});expect(login.status).toBe(200);const cookie=login.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');await login.arrayBuffer();return{cookie,...await(await send({cookie},'/api/v1/me')).json()};
}
async function file(who,{bound=false}={}){
 const fileId=uuid(),entityId=bound?uuid():null;
 if(bound)await env.DB.prepare("INSERT INTO cloud_entities(account_id,entity_id,entity_type,version,tombstone,finalized,payload_schema,payload_json) VALUES(?,?,'invoices',1,0,1,1,'{}')").bind(who.accountId,entityId).run();
 const r=await send(who,'/api/v1/files/reservations',{operationId:uuid(),files:[{fileId,role:'invoice_pdf',mimeType:'application/pdf',size:pdf.length,sha256:await sha256(pdf),binding:{mode:bound?'existing':'staging',entityId}}]});expect(r.status).toBe(201);await r.arrayBuffer();
 const u=await exports.default.fetch(`${origin}/api/v1/files/${fileId}/content`,{method:'PUT',headers:{Origin:origin,Cookie:who.cookie,'Content-Type':'application/pdf','X-Upload-Id':uuid()},body:pdf});expect(u.status).toBe(200);await u.arrayBuffer();
 return{fileId,entityId,...await new D1FileTransfers(env.DB).metadata(who.accountId,fileId)};
}
async function setup({boundOld=false}={}){
 const who=await user(),old=await file(who,{bound:boundOld});
 if(boundOld){const r=await send(who,`/api/v1/files/${old.fileId}/trash`,{operationId:uuid(),expectedRevision:0});expect(r.status).toBe(200);await r.arrayBuffer();await env.DB.prepare('UPDATE cloud_file_assets SET deleted_at=0,purge_after=604800000 WHERE account_id=? AND id=?').bind(who.accountId,old.fileId).run();}
 else{await env.DB.prepare('UPDATE cloud_file_assets SET staging_activity_at=1 WHERE account_id=? AND id=?').bind(who.accountId,old.fileId).run();const r=await send(who,'/api/v1/files/staging/expire',{fileIds:[old.fileId]});expect((await r.json()).expired).toEqual([old.fileId]);}
 const r=await send(who,'/api/v1/files/generations/rotate',{operationId:uuid(),blobId:old.blob_id,expectedGenerationId:old.generation_id});expect(r.status).toBe(200);await r.arrayBuffer();
 const fresh=await file(who,{bound:true}),repository=new D1GenerationPurge(env.DB),objects=new R2ObjectStore(env.FILES);
 return{who,old,fresh,repository,objects,service:new GenerationPurge({repository,objects}),body:{generationIds:[old.generation_id]}};
}
const cleanup=(s,body=s.body)=>send(s.who,'/api/v1/files/generations/cleanup',body);
const state=s=>env.DB.prepare('SELECT * FROM cloud_file_generation_purge_claims WHERE account_id=? AND generation_id=?').bind(s.who.accountId,s.old.generation_id).first();
const expireClaim=s=>env.DB.prepare('UPDATE cloud_file_generation_purge_claims SET claim_until=0 WHERE account_id=? AND generation_id=?').bind(s.who.accountId,s.old.generation_id).run();
async function freshIntact(s){const r=await send(s.who,`/api/v1/files/${s.fresh.fileId}`);expect(r.status).toBe(200);expect(new Uint8Array(await r.arrayBuffer())).toEqual(pdf);}
beforeAll(async()=>{await applyD1Migrations(env.DB,env.TEST_MIGRATIONS);});

test('authenticated physical purge removes only its retained old key and confirmed jobs recheck late puts',async()=>{
 const s=await setup({boundOld:true});
 const jobs=(await env.DB.prepare('SELECT * FROM cloud_file_generation_purge_jobs WHERE account_id=?').bind(s.who.accountId).all()).results;
 const receipts=(await env.DB.prepare('SELECT receipt_json FROM cloud_file_actions WHERE account_id=?').bind(s.who.accountId).all()).results;
 const asset=await env.DB.prepare('SELECT * FROM cloud_file_assets WHERE account_id=? AND id=?').bind(s.who.accountId,s.old.fileId).first();
 const response=await cleanup(s);expect(response.status).toBe(200);expect(await response.json()).toEqual({processed:s.body.generationIds,confirmed:s.body.generationIds,pending:[],skipped:[]});
 expect(await s.objects.head(s.old.object_key)).toBeNull();await freshIntact(s);expect((await state(s)).claim_generation).toBe(1);
 expect((await cleanup(s)).status).toBe(200);expect((await state(s)).claim_generation).toBe(2);
 // A crashed writer has no finally: a late old-key PUT after the ACK must still
 // be removable by a new pass over the same durable job.
 await s.objects.put(s.old.object_key,pdf,'application/pdf');expect((await cleanup(s)).status).toBe(200);expect(await s.objects.head(s.old.object_key)).toBeNull();expect((await state(s)).claim_generation).toBe(3);
 expect((await env.DB.prepare('SELECT * FROM cloud_file_generation_purge_jobs WHERE account_id=?').bind(s.who.accountId).all()).results).toEqual(jobs);
 expect((await env.DB.prepare('SELECT receipt_json FROM cloud_file_actions WHERE account_id=?').bind(s.who.accountId).all()).results).toEqual(receipts);
 expect(await env.DB.prepare('SELECT * FROM cloud_file_assets WHERE account_id=? AND id=?').bind(s.who.accountId,s.old.fileId).first()).toEqual(asset);await freshIntact(s);
});

test('an actual R2 delete followed by a lost response stays pending and safely retries',async()=>{
 const s=await setup(),objects=Object.create(s.objects);let deleted=false;
 objects.delete=async key=>{await s.objects.delete(key);deleted=true;throw new Error('synthetic lost R2 ACK');};
 await expect(new GenerationPurge({repository:s.repository,objects}).cleanup(s.who,s.body)).rejects.toThrow('synthetic lost R2 ACK');
 expect(deleted).toBe(true);expect(await s.objects.head(s.old.object_key)).toBeNull();expect((await state(s)).status).toBe('pending');
 expect((await s.service.cleanup(s.who,s.body)).confirmed).toEqual(s.body.generationIds);expect((await state(s)).claim_generation).toBe(2);await freshIntact(s);
});

test('a committed DB confirmation with lost ACK is reclaimable without rewriting its immutable job',async()=>{
 const s=await setup(),repository=Object.create(s.repository);
 repository.confirm=async(...args)=>{expect(await s.repository.confirm(...args)).toBe(true);throw new Error('synthetic lost DB ACK');};
 await expect(new GenerationPurge({repository,objects:s.objects}).cleanup(s.who,s.body)).rejects.toThrow('synthetic lost DB ACK');
 expect((await state(s)).status).toBe('confirmed');expect(await s.objects.head(s.old.object_key)).toBeNull();
 expect((await s.service.cleanup(s.who,s.body)).confirmed).toEqual(s.body.generationIds);expect((await state(s)).claim_generation).toBe(2);await freshIntact(s);
});

test('stale claim ACK and release cannot touch a newer claimant while a delayed old delete remains on the old key',async()=>{
 const s=await setup(),first=await s.repository.claim(s.who.accountId,s.old.generation_id);let release,started;
 const gate=new Promise(resolve=>{release=resolve;}),ready=new Promise(resolve=>{started=resolve;});
 const delayed=(async()=>{await s.repository.assertClaim(s.who.accountId,first);started();await gate;await s.objects.delete(first.object_key);})();await ready;
 try{
  await expireClaim(s);const next=await s.repository.claim(s.who.accountId,s.old.generation_id);expect(next.claim_generation).toBe(first.claim_generation+1);
  expect(await s.repository.confirm(s.who.accountId,first)).toBe(false);expect(await s.repository.release(s.who.accountId,first)).toBe(false);
  expect((await state(s)).claim_token).toBe(next.claim_token);
  release();await delayed;expect(await s.objects.head(s.old.object_key)).toBeNull();await freshIntact(s);
  await s.objects.put(s.old.object_key,pdf,'application/pdf');
  await s.repository.release(s.who.accountId,next);expect((await s.service.cleanup(s.who,s.body)).confirmed).toEqual(s.body.generationIds);
 }finally{release();await delayed;}
});

test('HEAD errors undefined and remaining objects are never confirmations and delete failure preserves bytes',async()=>{
 const s=await setup();
 for(const mode of ['delete-error','head-error','head-undefined','still-present']){
  await s.objects.put(s.old.object_key,pdf,'application/pdf');const objects=Object.create(s.objects);
  if(mode==='delete-error')objects.delete=async()=>{throw new Error('synthetic delete failure');};
  if(mode==='head-error')objects.head=async()=>{throw new Error('synthetic HEAD failure');};
  if(mode==='head-undefined')objects.head=async()=>undefined;
  if(mode==='still-present')objects.delete=async()=>{};
  await expect(new GenerationPurge({repository:s.repository,objects}).cleanup(s.who,s.body)).rejects.toThrow();
  const row=await state(s);expect(row.status).toBe('pending');expect(row.confirmed_at).toBeNull();await freshIntact(s);
  if(mode==='delete-error'||mode==='still-present')expect(await s.objects.head(s.old.object_key)).not.toBeNull();
 }
 expect((await s.service.cleanup(s.who,s.body)).confirmed).toEqual(s.body.generationIds);
});

test('foreign unknown and invalid batches cannot delete objects or expose claim tokens',async()=>{
 const a=await setup(),b=await setup(),ids=[b.old.generation_id,...Array.from({length:9},uuid)];
 const r=await cleanup(a,{generationIds:ids});expect(r.status).toBe(200);expect(await r.json()).toEqual({processed:[],confirmed:[],pending:[],skipped:ids});
 expect(await b.objects.head(b.old.object_key)).not.toBeNull();
 expect((await cleanup(a,{generationIds:[...ids,uuid()]})).status).toBe(400);expect((await cleanup(a,{generationIds:[a.old.generation_id,a.old.generation_id]})).status).toBe(400);
 expect((await cleanup(a,{generationIds:a.body.generationIds,objectKey:a.fresh.object_key})).status).toBe(400);
 expect(await state(a)).toBeNull();await freshIntact(a);await freshIntact(b);
});

test('pre-delete and confirmation rechecks fail closed if a protected reference changes during a claimed operation',async()=>{
 const s=await setup({boundOld:true}),claim=await s.repository.claim(s.who.accountId,s.old.generation_id);
 // Privileged fault injection emulates inconsistent legacy/administrative
 // state. Normal application routes cannot revive this retired reference.
 await env.DB.prepare('UPDATE cloud_file_assets SET purge_after=NULL WHERE account_id=? AND id=?').bind(s.who.accountId,s.old.fileId).run();
 await expect(s.repository.assertClaim(s.who.accountId,claim)).rejects.toMatchObject({status:409});expect(await s.repository.confirm(s.who.accountId,claim)).toBe(false);
 expect(await s.objects.head(s.old.object_key)).not.toBeNull();await s.repository.release(s.who.accountId,claim);
 expect(await s.repository.claim(s.who.accountId,s.old.generation_id)).toBeNull();
 await env.DB.prepare('UPDATE cloud_file_assets SET deleted_at=0,purge_after=604800000 WHERE account_id=? AND id=?').bind(s.who.accountId,s.old.fileId).run();
 expect((await s.service.cleanup(s.who,s.body)).confirmed).toEqual(s.body.generationIds);await freshIntact(s);
});

test('an expired unreclaimed claim cannot confirm and retained state cannot be deleted',async()=>{
 const s=await setup(),claim=await s.repository.claim(s.who.accountId,s.old.generation_id);await expireClaim(s);
 await expect(s.repository.assertClaim(s.who.accountId,claim)).rejects.toMatchObject({status:409});expect(await s.repository.confirm(s.who.accountId,claim)).toBe(false);
 await expect(env.DB.prepare('DELETE FROM cloud_file_generation_purge_claims WHERE account_id=? AND generation_id=?').bind(s.who.accountId,s.old.generation_id).run()).rejects.toThrow();
 expect((await s.service.cleanup(s.who,s.body)).confirmed).toEqual(s.body.generationIds);await freshIntact(s);
});
