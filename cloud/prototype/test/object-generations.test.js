import {env,exports} from 'cloudflare:workers';
import {applyD1Migrations} from 'cloudflare:test';
import {beforeAll,expect,test} from 'vitest';
import {register} from './auth-fixture.js';
import {canonical,sha256} from '../src/domain/protocol.js';
import {D1FileTransfers} from '../src/adapters/d1-file-transfers.js';
import {D1FileBindings} from '../src/adapters/d1-file-bindings.js';
const origin='http://localhost:8787',uuid=()=>crypto.randomUUID();
const pdf=new TextEncoder().encode('%PDF-1.7\nSynthetic immutable generations\n%%EOF\n');
const send=(who,path,body)=>exports.default.fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{Origin:origin,'Content-Type':'application/json',...(who?{Cookie:who.cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
async function user(){
 const email=`${uuid()}@example.invalid`,password='SyntheticGeneration92!';
 const reg=await register((path,body)=>send(null,path,body),{name:'Generation test',email,password});expect(reg.status).toBe(200);await reg.arrayBuffer();
 const login=await send(null,'/api/auth/sign-in/email',{email,password});expect(login.status).toBe(200);const cookie=login.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');await login.arrayBuffer();
 return{cookie,...await(await send({cookie},'/api/v1/me')).json()};
}
async function target(who){const id=uuid();await env.DB.prepare("INSERT INTO cloud_entities(account_id,entity_id,entity_type,version,tombstone,finalized,payload_schema,payload_json) VALUES(?,?,'invoices',1,0,1,1,'{}')").bind(who.accountId,id).run();return id;}
async function reserve(who,{entityId=null}={}){
 const fileId=uuid(),body={operationId:uuid(),files:[{fileId,role:'invoice_pdf',mimeType:'application/pdf',size:pdf.length,sha256:await sha256(pdf),binding:{mode:entityId?'existing':'staging',entityId}}]};
 const response=await send(who,'/api/v1/files/reservations',body);expect(response.status).toBe(201);return{fileId,body,receipt:await response.json()};
}
const put=(who,fileId,uploadId=uuid())=>exports.default.fetch(`${origin}/api/v1/files/${fileId}/content`,{method:'PUT',headers:{Origin:origin,Cookie:who.cookie,'Content-Type':'application/pdf','X-Upload-Id':uploadId},body:pdf});
const row=(who,id)=>env.DB.prepare('SELECT * FROM cloud_file_assets WHERE account_id=? AND id=?').bind(who.accountId,id).first();
const rawLegacy=(who,id)=>env.DB.prepare('SELECT a.*,b.object_key FROM cloud_file_assets a JOIN cloud_file_blobs b ON b.account_id=a.account_id AND b.id=a.blob_id WHERE a.account_id=? AND a.id=?').bind(who.accountId,id).first();
// Test-only preparation. No public generation rotation or purge is enabled.
async function seedHead(who,blobId){
 const id=uuid(),key=`${who.accountId}/${uuid()}`;
 await env.DB.prepare('INSERT INTO cloud_file_generations(account_id,id,blob_id,object_key) VALUES(?,?,?,?)').bind(who.accountId,id,blobId,key).run();
 await env.DB.prepare('UPDATE cloud_file_blobs SET current_generation_id=? WHERE account_id=? AND id=?').bind(id,who.accountId,blobId).run();return{id,key};
}
async function legacyUpload(who,fileId,{complete=true}={}){
 const file=await rawLegacy(who,fileId),id=uuid(),token=uuid();
 await env.DB.prepare("INSERT INTO cloud_file_uploads(account_id,id,file_id,blob_id,lease_token,temp_key,status,lease_until) VALUES(?,?,?,?,?,?,'active',?)")
  .bind(who.accountId,id,fileId,file.blob_id,token,`_tmp/${who.accountId}/${uuid()}`,complete?Date.now()+60000:0).run();
 if(complete){await env.FILES.put(file.object_key,pdf);await env.DB.prepare('INSERT INTO cloud_file_upload_commits(account_id,upload_id,lease_token) VALUES(?,?,?)').bind(who.accountId,id,token).run();}
 return{id,token,file};
}
let legacy;
beforeAll(async()=>{
 await applyD1Migrations(env.DB,env.TEST_MIGRATIONS.slice(0,10));
 const who=await user(),completed=await reserve(who),active=await reserve(who),bound=await reserve(who,{entityId:await target(who)});
 const uploads=[await legacyUpload(who,completed.fileId),await legacyUpload(who,bound.fileId)];
 const bindingFile=await reserve(who),bindingUpload=await legacyUpload(who,bindingFile.fileId),entityId=await target(who),input={fileId:bindingFile.fileId,operationId:uuid(),entityId,expectedRevision:0};
 const f=await rawLegacy(who,bindingFile.fileId);
 await env.DB.prepare('INSERT INTO cloud_file_bindings(account_id,operation_id,file_id,entity_id,expected_revision,content_hash,checked_blob_id,checked_sha256,checked_size,checked_mime_type,checked_role,checked_entity_type) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
  .bind(who.accountId,input.operationId,f.id,entityId,0,await sha256(new TextEncoder().encode(canonical(input))),f.blob_id,f.sha256,f.size,f.mime_type,f.role,f.entity_type).run();
 uploads.push(await legacyUpload(who,active.fileId,{complete:false}));
 for(const candidate of [completed,active]){
  await env.DB.prepare('UPDATE cloud_file_assets SET staging_activity_at=1 WHERE account_id=? AND id=?').bind(who.accountId,candidate.fileId).run();
  expect((await send(who,'/api/v1/files/staging/expire',{fileIds:[candidate.fileId]})).status).toBe(200);
 }
 const uploadRows=(await env.DB.prepare('SELECT * FROM cloud_file_uploads WHERE account_id=? ORDER BY id').bind(who.accountId).all()).results;
 const attempts=(await env.DB.prepare('SELECT * FROM cloud_file_upload_attempts WHERE account_id=? ORDER BY lease_token').bind(who.accountId).all()).results;
 const bindings=(await env.DB.prepare('SELECT * FROM cloud_file_bindings WHERE account_id=?').bind(who.accountId).all()).results;
 legacy={who,completed,active,bound,uploads,bindingFile,bindingUpload,input,uploadRows,attempts,bindings};
 await applyD1Migrations(env.DB,env.TEST_MIGRATIONS.slice(10));
});

test('0010 migration backfills expired completed and late-active rows without rewriting receipts or history',async()=>{
 const{who}=legacy;
 for(const [table,rows,key]of [['cloud_file_uploads',legacy.uploadRows,'generation_id'],['cloud_file_upload_attempts',legacy.attempts,'generation_id'],['cloud_file_bindings',legacy.bindings,'checked_generation_id']]){
  const after=(await env.DB.prepare(`SELECT * FROM ${table} WHERE account_id=? ${table==='cloud_file_uploads'?'ORDER BY id':table==='cloud_file_upload_attempts'?'ORDER BY lease_token':''}`).bind(who.accountId).all()).results;
  expect(after.map(({[key]:generation,...rest})=>rest)).toEqual(rows);expect(after.every(r=>r[key]===r.blob_id||r[key]===r.checked_blob_id)).toBe(true);
 }
 expect((await row(who,legacy.completed.fileId)).revision).toBe(1);expect((await row(who,legacy.active.fileId)).revision).toBe(1);
 expect(await(await send(who,'/api/v1/files/reservations',legacy.bound.body)).json()).toEqual(legacy.bound.receipt);
 expect(new Uint8Array(await(await send(who,`/api/v1/files/${legacy.bound.fileId}`)).arrayBuffer())).toEqual(pdf);
 const replay=await send(who,`/api/v1/files/${legacy.bindingFile.fileId}/bind`,{operationId:legacy.input.operationId,entityId:legacy.input.entityId,expectedRevision:0});expect(replay.status).toBe(200);expect(await replay.json()).toEqual(JSON.parse(legacy.bindings[0].receipt_json));
 await expect(new D1FileTransfers(env.DB).begin(who.accountId,await new D1FileTransfers(env.DB).metadata(who.accountId,legacy.active.fileId),uuid())).rejects.toMatchObject({status:409});
});

test('head changes never reroute existing files and an unverified generation cannot borrow verified state',async()=>{
 const who=await user(),old=await reserve(who,{entityId:await target(who)});const uploaded=await put(who,old.fileId);expect(uploaded.status).toBe(200);await uploaded.arrayBuffer();
 const repo=new D1FileTransfers(env.DB),first=await repo.metadata(who.accountId,old.fileId),next=await seedHead(who,first.blob_id),fresh=await reserve(who,{entityId:await target(who)});
 const second=await repo.metadata(who.accountId,fresh.fileId);expect(second.generation_id).toBe(next.id);expect(first.generation_id).not.toBe(next.id);expect(second.object_key).toBe(next.key);
 expect((await repo.metadata(who.accountId,old.fileId)).object_key).toBe(first.object_key);
 await expect(env.DB.prepare("UPDATE cloud_file_assets SET status='available' WHERE account_id=? AND id=?").bind(who.accountId,fresh.fileId).run()).rejects.toThrow();
 expect((await send(who,`/api/v1/files/${fresh.fileId}`)).status).toBe(404);
 expect(new Uint8Array(await(await send(who,`/api/v1/files/${old.fileId}`)).arrayBuffer())).toEqual(pdf);
 const transferred=await put(who,fresh.fileId);expect(transferred.status).toBe(200);await transferred.arrayBuffer();
 expect(new Uint8Array(await(await env.FILES.get(first.object_key)).arrayBuffer())).toEqual(pdf);expect(new Uint8Array(await(await env.FILES.get(next.key)).arrayBuffer())).toEqual(pdf);
 await seedHead(who,first.blob_id);const bad=pdf.slice();bad[12]^=1;await env.FILES.put(next.key,bad);
 expect((await send(who,`/api/v1/files/${fresh.fileId}`)).status).toBe(409);expect((await send(who,`/api/v1/files/${old.fileId}`)).status).toBe(200);
});

test('a verified legacy blob flag cannot publish an unverified later generation',async()=>{
 const who=legacy.who,old=await new D1FileTransfers(env.DB).metadata(who.accountId,legacy.bound.fileId);
 expect((await env.DB.prepare('SELECT status FROM cloud_file_blobs WHERE account_id=? AND id=?').bind(who.accountId,old.blob_id).first()).status).toBe('verified');
 const next=await seedHead(who,old.blob_id),fresh=await reserve(who,{entityId:await target(who)});
 expect((await row(who,fresh.fileId)).generation_id).toBe(next.id);
 await expect(env.DB.prepare("UPDATE cloud_file_assets SET status='available' WHERE account_id=? AND id=?").bind(who.accountId,fresh.fileId).run()).rejects.toThrow();
 expect((await send(who,`/api/v1/files/${fresh.fileId}`)).status).toBe(404);
 expect((await send(who,`/api/v1/files/${legacy.bound.fileId}`)).status).toBe(200);
});

test('parallel uploads and attempt history are pinned per generation and cannot be retargeted',async()=>{
 const who=await user(),old=await reserve(who),repo=new D1FileTransfers(env.DB),first=await repo.metadata(who.accountId,old.fileId),next=await seedHead(who,first.blob_id),fresh=await reserve(who),second=await repo.metadata(who.accountId,fresh.fileId);
 const [a,b]=await Promise.all([repo.begin(who.accountId,first,uuid()),repo.begin(who.accountId,second,uuid())]);
 expect(a.generation_id).toBe(first.generation_id);expect(b.generation_id).toBe(next.id);
 const history=(await repo.attemptHistory(who.accountId,old.fileId,a.id))[0];expect(history.generation_id).toBe(first.generation_id);
 for(const [table,key,value]of [['cloud_file_assets','id',old.fileId],['cloud_file_uploads','id',a.id],['cloud_file_upload_attempts','lease_token',a.lease_token]]){
  await expect(env.DB.prepare(`UPDATE ${table} SET generation_id=? WHERE account_id=? AND ${key}=?`).bind(next.id,who.accountId,value).run()).rejects.toThrow();
 }
 await env.DB.prepare('UPDATE cloud_file_uploads SET lease_until=0 WHERE account_id=? AND id=?').bind(who.accountId,a.id).run();
 const retry=await repo.begin(who.accountId,first,uuid());await repo.assertLease(who.accountId,b);expect(retry.generation_id).toBe(first.generation_id);
 await env.FILES.put(first.object_key,pdf);await repo.finish(who.accountId,retry);
 expect((await env.DB.prepare('SELECT status FROM cloud_file_generations WHERE account_id=? AND id=?').bind(who.accountId,next.id).first()).status).toBe('reserved');
 await expect(repo.finish(who.accountId,{...b,generation_id:first.generation_id})).rejects.toMatchObject({status:409});
 await expect(env.DB.prepare('UPDATE cloud_file_generations SET object_key=? WHERE account_id=? AND id=?').bind(`${who.accountId}/${uuid()}`,who.accountId,next.id).run()).rejects.toThrow();
 await expect(env.DB.prepare('DELETE FROM cloud_file_generations WHERE account_id=? AND id=?').bind(who.accountId,next.id).run()).rejects.toThrow();
 await expect(env.DB.prepare("UPDATE cloud_file_blobs SET status='verified' WHERE account_id=? AND id=?").bind(who.accountId,first.blob_id).run()).rejects.toThrow();
});

test('a late native delete and put on the old key cannot reach a newer generation',async()=>{
 const who=await user(),old=await reserve(who,{entityId:await target(who)}),repo=new D1FileTransfers(env.DB);
 const uploaded=await put(who,old.fileId);expect(uploaded.status).toBe(200);await uploaded.arrayBuffer();
 const first=await repo.metadata(who.accountId,old.fileId),next=await seedHead(who,first.blob_id),fresh=await reserve(who,{entityId:await target(who)});
 const transferred=await put(who,fresh.fileId);expect(transferred.status).toBe(200);await transferred.arrayBuffer();
 // Fault injection only: the application exposes no generation purge/delete.
 await env.FILES.delete(first.object_key);expect(await env.FILES.head(first.object_key)).toBeNull();
 expect(new Uint8Array(await(await send(who,`/api/v1/files/${fresh.fileId}`)).arrayBuffer())).toEqual(pdf);
 const corrupt=pdf.slice();corrupt[12]^=1;await env.FILES.put(first.object_key,corrupt);
 expect((await send(who,`/api/v1/files/${old.fileId}`)).status).toBe(409);
 expect(new Uint8Array(await(await send(who,`/api/v1/files/${fresh.fileId}`)).arrayBuffer())).toEqual(pdf);
 expect(new Uint8Array(await(await env.FILES.get(next.key)).arrayBuffer())).toEqual(pdf);
});

test('binding proof and generation heads reject different generation blob and account identities',async()=>{
 const who=await user(),other=await user(),old=await reserve(who),upload=await put(who,old.fileId);expect(upload.status).toBe(200);await upload.arrayBuffer();
 const repo=new D1FileTransfers(env.DB),first=await repo.metadata(who.accountId,old.fileId),next=await seedHead(who,first.blob_id),fresh=await reserve(who),second=await repo.metadata(who.accountId,fresh.fileId);
 const transferred=await put(who,fresh.fileId);expect(transferred.status).toBe(200);await transferred.arrayBuffer();
 const input={fileId:fresh.fileId,entityId:await target(who),operationId:uuid(),expectedRevision:0,contentHash:'a'.repeat(64)};
 await expect(new D1FileBindings(env.DB).bind(who.accountId,input,{...second,generation_id:first.generation_id})).rejects.toMatchObject({status:409});
 expect((await row(who,fresh.fileId)).binding_state).toBe('staged');
 const foreign=await reserve(other),foreignFile=await repo.metadata(other.accountId,foreign.fileId);
 await expect(env.DB.prepare('UPDATE cloud_file_blobs SET current_generation_id=? WHERE account_id=? AND id=?').bind(foreignFile.generation_id,who.accountId,first.blob_id).run()).rejects.toThrow();
 await expect(env.DB.prepare('INSERT INTO cloud_file_uploads(account_id,id,file_id,blob_id,generation_id,lease_token,temp_key,status,lease_until) VALUES(?,?,?,?,?,?,?,\'active\',9999999999999)')
  .bind(who.accountId,uuid(),old.fileId,first.blob_id,next.id,uuid(),`_tmp/${who.accountId}/${uuid()}`).run()).rejects.toThrow();
});
