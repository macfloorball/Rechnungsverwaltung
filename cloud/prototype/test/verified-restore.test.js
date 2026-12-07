import {env,exports} from 'cloudflare:workers';
import {applyD1Migrations} from 'cloudflare:test';
import {beforeAll,expect,test} from 'vitest';
import {register} from './auth-fixture.js';
import {canonical,sha256} from '../src/domain/protocol.js';
import {D1FileLifecycle} from '../src/adapters/d1-file-lifecycle.js';
import {changeFileLifecycle} from '../src/domain/file-lifecycle.js';
import {FileTransfers} from '../src/domain/file-transfers.js';
import {R2ObjectStore} from '../src/adapters/r2.js';
import images from './fixtures/images.json';
const origin='http://localhost:8787',uuid=()=>crypto.randomUUID();
const pdf=new TextEncoder().encode('%PDF-1.7\nSynthetic verified restore\n%%EOF\n');
const png=Uint8Array.from(atob(images.adam7),c=>c.charCodeAt(0));
const send=(who,path,body)=>exports.default.fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{Origin:origin,'Content-Type':'application/json',...(who?{Cookie:who.cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
async function user(){
 const email=`${uuid()}@example.invalid`,password='SyntheticRestore92!';
 const reg=await register((path,body)=>send(null,path,body),{name:'Restore test',email,password});expect(reg.status).toBe(200);await reg.arrayBuffer();
 const login=await send(null,'/api/auth/sign-in/email',{email,password});expect(login.status).toBe(200);const cookie=login.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');await login.arrayBuffer();return{cookie,...await(await send({cookie},'/api/v1/me')).json()};
}
async function file(who,{profile=false}={}){
 const fileId=uuid(),entityId=uuid(),bytes=profile?png:pdf,mimeType=profile?'image/png':'application/pdf',role=profile?'profile_logo':'invoice_pdf';
 await env.DB.prepare('INSERT INTO cloud_entities(account_id,entity_id,entity_type,version,tombstone,finalized,payload_schema,payload_json) VALUES(?,?,?,1,0,?,1,?)').bind(who.accountId,entityId,profile?'organizations':'invoices',profile?0:1,'{}').run();
 const reserved=await send(who,'/api/v1/files/reservations',{operationId:uuid(),files:[{fileId,role,mimeType,size:bytes.length,sha256:await sha256(bytes),binding:{mode:'existing',entityId}}]});expect(reserved.status).toBe(201);await reserved.arrayBuffer();
 const uploaded=await exports.default.fetch(`${origin}/api/v1/files/${fileId}/content`,{method:'PUT',headers:{Origin:origin,Cookie:who.cookie,'Content-Type':mimeType,'X-Upload-Id':uuid()},body:bytes});expect(uploaded.status).toBe(200);await uploaded.arrayBuffer();
 return{fileId,entityId,bytes,...await new D1FileLifecycle(env.DB).restoreMetadata(who.accountId,fileId)};
}
const action=(who,fileId,verb,revision,operationId=uuid())=>send(who,`/api/v1/files/${fileId}/${verb}`,{operationId,expectedRevision:revision});
const row=(who,id)=>env.DB.prepare('SELECT * FROM cloud_file_assets WHERE account_id=? AND id=?').bind(who.accountId,id).first();
const count=async who=>(await env.DB.prepare('SELECT count(*) n FROM cloud_file_actions WHERE account_id=?').bind(who.accountId).first()).n;
async function oldAction(who,fileId,action,expectedRevision){
 const input={fileId,action,operationId:uuid(),expectedRevision};
 await env.DB.prepare('INSERT INTO cloud_file_actions(account_id,operation_id,file_id,action,expected_revision,content_hash) VALUES(?,?,?,?,?,?)')
  .bind(who.accountId,input.operationId,fileId,action,expectedRevision,await sha256(new TextEncoder().encode(canonical(input)))).run();
 return{...input,receipt:(await env.DB.prepare('SELECT receipt_json FROM cloud_file_actions WHERE account_id=? AND operation_id=?').bind(who.accountId,input.operationId).first()).receipt_json};
}
let legacy;
beforeAll(async()=>{
 await applyD1Migrations(env.DB,env.TEST_MIGRATIONS.slice(0,11));
 const who=await user(),f=await file(who);await oldAction(who,f.fileId,'trash',0);const restored=await oldAction(who,f.fileId,'restore',1);await oldAction(who,f.fileId,'trash',2);
 legacy={who,f,restored};await applyD1Migrations(env.DB,env.TEST_MIGRATIONS.slice(11));
});

test('legacy restore receipt replays without reading bytes or republishing after later trash',async()=>{
 const{who,f,restored}=legacy;await env.FILES.delete(f.object_key);
 const replay=await action(who,f.fileId,'restore',1,restored.operationId);expect(replay.status).toBe(200);expect(await replay.json()).toEqual(JSON.parse(restored.receipt));
 expect((await row(who,f.fileId)).status).toBe('deleted');expect((await row(who,f.fileId)).revision).toBe(3);
 expect((await action(who,f.fileId,'restore',3)).status).toBe(409);expect(await count(who)).toBe(3);
 expect((await env.DB.prepare('SELECT receipt_json FROM cloud_file_actions WHERE account_id=? AND operation_id=?').bind(who.accountId,restored.operationId).first()).receipt_json).toBe(restored.receipt);
});

test('missing or corrupt actual canonical bytes leave deletion revision and receipts unchanged',async()=>{
 const who=await user(),f=await file(who),deleted=await action(who,f.fileId,'trash',0);expect(deleted.status).toBe(200);await deleted.arrayBuffer();
 const before=await row(who,f.fileId);await env.FILES.delete(f.object_key);expect((await action(who,f.fileId,'restore',1)).status).toBe(409);
 const bad=pdf.slice();bad[12]^=1;await env.FILES.put(f.object_key,bad);expect((await action(who,f.fileId,'restore',1)).status).toBe(409);
 expect(await row(who,f.fileId)).toEqual(before);expect(await count(who)).toBe(1);
 await env.FILES.put(f.object_key,pdf);const restored=await action(who,f.fileId,'restore',1);expect(restored.status).toBe(200);expect((await restored.json()).revision).toBe(2);
 expect(new Uint8Array(await(await send(who,`/api/v1/files/${f.fileId}`)).arrayBuffer())).toEqual(pdf);
});

test('restore reads its pinned generation and CAS rejects a proof for another generation',async()=>{
 const who=await user(),f=await file(who);const deleted=await action(who,f.fileId,'trash',0);expect(deleted.status).toBe(200);await deleted.arrayBuffer();
 const next=uuid(),key=`${who.accountId}/${uuid()}`;await env.DB.prepare("INSERT INTO cloud_file_generations(account_id,id,blob_id,object_key,status,verified_at) VALUES(?,?,?,?,'verified',1)").bind(who.accountId,next,f.blob_id,key).run();
 await env.FILES.put(key,pdf);await env.DB.prepare('UPDATE cloud_file_blobs SET current_generation_id=? WHERE account_id=? AND id=?').bind(next,who.accountId,f.blob_id).run();
 const bad=pdf.slice();bad[12]^=1;await env.FILES.put(f.object_key,bad);expect((await action(who,f.fileId,'restore',1)).status).toBe(409);
 await env.FILES.put(f.object_key,pdf);const input={fileId:f.fileId,action:'restore',operationId:uuid(),expectedRevision:1,contentHash:'a'.repeat(64)};
 await expect(new D1FileLifecycle(env.DB).apply(who.accountId,input,{...f,generation_id:next})).rejects.toMatchObject({status:409});
 expect((await action(who,f.fileId,'restore',1)).status).toBe(200);
 expect((await row(who,f.fileId)).generation_id).toBe(f.generation_id);
});

test('metadata and entity races after verification roll back the restore and its receipt',async()=>{
 const who=await user(),f=await file(who,{profile:true}),deleted=await action(who,f.fileId,'trash',0);expect(deleted.status).toBe(200);await deleted.arrayBuffer();
 const verifier=new FileTransfers({objects:new R2ObjectStore(env.FILES)}),repo=new D1FileLifecycle(env.DB);
 await expect(changeFileLifecycle(who,f.fileId,'restore',{operationId:uuid(),expectedRevision:1},repo,{verifyCanonical:async observed=>{
  await verifier.verifyCanonical(observed);await env.DB.prepare("UPDATE cloud_file_assets SET role='profile_signature' WHERE account_id=? AND id=?").bind(who.accountId,f.fileId).run();
 }})).rejects.toMatchObject({status:409});
 expect((await row(who,f.fileId)).status).toBe('deleted');expect(await count(who)).toBe(1);
 await env.DB.prepare("UPDATE cloud_file_assets SET role='profile_logo' WHERE account_id=? AND id=?").bind(who.accountId,f.fileId).run();
 await expect(changeFileLifecycle(who,f.fileId,'restore',{operationId:uuid(),expectedRevision:1},repo,{verifyCanonical:async observed=>{
  await verifier.verifyCanonical(observed);await env.DB.prepare('UPDATE cloud_entities SET tombstone=1 WHERE account_id=? AND entity_id=?').bind(who.accountId,f.entityId).run();
 }})).rejects.toMatchObject({status:409});
 expect((await row(who,f.fileId)).revision).toBe(1);expect(await count(who)).toBe(1);
});

test('cross-account restore is hidden and concurrent identical restore requests return one stored receipt',async()=>{
 const who=await user(),other=await user(),f=await file(who),deleted=await action(who,f.fileId,'trash',0);expect(deleted.status).toBe(200);await deleted.arrayBuffer();
 expect((await action(other,f.fileId,'restore',1)).status).toBe(404);
 const operationId=uuid(),restored=await Promise.all([action(who,f.fileId,'restore',1,operationId),action(who,f.fileId,'restore',1,operationId)]);
 expect(restored.map(r=>r.status)).toEqual([200,200]);expect(await restored[0].json()).toEqual(await restored[1].json());expect(await count(who)).toBe(2);
});
