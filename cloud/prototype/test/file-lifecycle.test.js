import {env,exports} from 'cloudflare:workers';
import {applyD1Migrations} from 'cloudflare:test';
import {beforeAll,expect,test} from 'vitest';
import {register} from './auth-fixture.js';
import {sha256} from '../src/domain/protocol.js';
import images from './fixtures/images.json';
const origin='http://localhost:8787',uuid=()=>crypto.randomUUID();
const pdf=new TextEncoder().encode('%PDF-1.7\nSynthetic trash\n%%EOF\n');
const logo=Uint8Array.from(atob(images.logo),c=>c.charCodeAt(0));
const send=(who,path,body)=>exports.default.fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{Origin:origin,'Content-Type':'application/json',...(who?{Cookie:who.cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
async function user(){
 const email=`${uuid()}@example.invalid`,password='SyntheticTrash92!';
 const reg=await register((path,body)=>send(null,path,body),{name:'Trash test',email,password});expect(reg.status).toBe(200);await reg.arrayBuffer();
 const login=await send(null,'/api/auth/sign-in/email',{email,password});expect(login.status).toBe(200);
 const cookie=login.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');await login.arrayBuffer();
 return{cookie,...await(await send({cookie},'/api/v1/me')).json()};
}
async function file(who,{profile=false,historicalImage=false,entityId=uuid()}={}){
 const bytes=profile||historicalImage?logo:pdf,role=profile?'profile_logo':historicalImage?'invoice_logo_snapshot':'invoice_pdf',mimeType=profile||historicalImage?'image/jpeg':'application/pdf',entityType=profile?'organizations':'invoices';
 await env.DB.prepare("INSERT INTO cloud_entities(account_id,entity_id,entity_type,version,tombstone,finalized,payload_schema,payload_json) VALUES(?,?,?,1,0,?,1,'{}') ON CONFLICT DO NOTHING").bind(who.accountId,entityId,entityType,profile?0:1).run();
 const fileId=uuid();const reserved=await send(who,'/api/v1/files/reservations',{operationId:uuid(),files:[{fileId,role,mimeType,size:bytes.length,sha256:await sha256(bytes),binding:{mode:'existing',entityId}}]});expect(reserved.status).toBe(201);await reserved.arrayBuffer();
 const uploaded=await exports.default.fetch(`${origin}/api/v1/files/${fileId}/content`,{method:'PUT',headers:{Origin:origin,Cookie:who.cookie,'Content-Type':mimeType,'X-Upload-Id':uuid()},body:bytes});expect(uploaded.status).toBe(200);await uploaded.arrayBuffer();
 return{fileId,entityId,bytes};
}
const action=(who,fileId,verb,expectedRevision,operationId=uuid())=>send(who,`/api/v1/files/${fileId}/${verb}`,{operationId,expectedRevision});
const row=(who,id)=>env.DB.prepare('SELECT * FROM cloud_file_assets WHERE account_id=? AND id=?').bind(who.accountId,id).first();
beforeAll(async()=>{await applyD1Migrations(env.DB,env.TEST_MIGRATIONS);});

test('final invoice trash is replay-safe and restores the same bytes without changing snapshots or shared blobs',async()=>{
 const who=await user(),a=await file(who),b=await file(who),operationId=uuid();
 const before=await env.DB.prepare('SELECT * FROM cloud_entities WHERE account_id=? AND entity_id=?').bind(who.accountId,a.entityId).first();
 const blobs=await env.DB.prepare('SELECT * FROM cloud_file_blobs WHERE account_id=?').bind(who.accountId).all();
 const receipt=await(await action(who,a.fileId,'trash',0,operationId)).json();expect(receipt.status).toBe('deleted');expect(receipt.revision).toBe(1);
 const deleted=await row(who,a.fileId);expect(deleted.purge_after-deleted.deleted_at).toBe(604800000);
 expect((await send(who,`/api/v1/files/${a.fileId}`)).status).toBe(404);
 expect(new Uint8Array(await(await send(who,`/api/v1/files/${b.fileId}`)).arrayBuffer())).toEqual(pdf);
 expect(await(await action(who,a.fileId,'trash',0,operationId)).json()).toEqual(receipt);
 expect((await row(who,a.fileId)).purge_after).toBe(deleted.purge_after);
 expect((await action(who,b.fileId,'trash',0,operationId)).status).toBe(409);
 const restored=await action(who,a.fileId,'restore',1);expect(restored.status).toBe(200);expect((await restored.json()).revision).toBe(2);
 expect(new Uint8Array(await(await send(who,`/api/v1/files/${a.fileId}`)).arrayBuffer())).toEqual(pdf);
 expect(await env.DB.prepare('SELECT * FROM cloud_entities WHERE account_id=? AND entity_id=?').bind(who.accountId,a.entityId).first()).toEqual(before);
 expect((await env.DB.prepare('SELECT * FROM cloud_file_blobs WHERE account_id=?').bind(who.accountId).all()).results).toEqual(blobs.results);
 // Replay is a stored historical receipt, not another deletion after restore.
 expect(await(await action(who,a.fileId,'trash',0,operationId)).json()).toEqual(receipt);
 expect((await row(who,a.fileId)).status).toBe('available');
});

test('cross-account IDs are hidden and concurrent CAS allows exactly one transition',async()=>{
 const alice=await user(),bob=await user(),a=await file(alice);
 expect((await action(bob,a.fileId,'trash',0)).status).toBe(404);
 const results=await Promise.all([action(alice,a.fileId,'trash',0),action(alice,a.fileId,'trash',0)]);
 expect(results.map(r=>r.status).sort()).toEqual([200,409]);
 expect((await row(alice,a.fileId)).revision).toBe(1);
 expect((await env.DB.prepare('SELECT count(*) n FROM cloud_file_actions WHERE account_id=?').bind(alice.accountId).first()).n).toBe(1);
});

test('expired restore, tombstoned binding and occupied profile slot roll back without touching bytes',async()=>{
 const who=await user(),expired=await file(who);expect((await action(who,expired.fileId,'trash',0)).status).toBe(200);
 await env.DB.prepare('UPDATE cloud_file_assets SET deleted_at=0,purge_after=604800000 WHERE account_id=? AND id=?').bind(who.accountId,expired.fileId).run();
 expect((await action(who,expired.fileId,'restore',1)).status).toBe(409);expect((await row(who,expired.fileId)).revision).toBe(1);
 const gone=await file(who);expect((await action(who,gone.fileId,'trash',0)).status).toBe(200);
 await env.DB.prepare('UPDATE cloud_entities SET tombstone=1 WHERE account_id=? AND entity_id=?').bind(who.accountId,gone.entityId).run();
 expect((await action(who,gone.fileId,'restore',1)).status).toBe(409);
 const old=await file(who,{profile:true});expect((await action(who,old.fileId,'trash',0)).status).toBe(200);
 const replacement=await file(who,{profile:true,entityId:old.entityId});
 expect((await action(who,old.fileId,'restore',1)).status).toBe(409);expect((await row(who,old.fileId)).status).toBe('deleted');
 expect(new Uint8Array(await(await send(who,`/api/v1/files/${replacement.fileId}`)).arrayBuffer())).toEqual(logo);
});

test('historical image snapshots and archived profile assets remain protected',async()=>{
 const who=await user(),snapshot=await file(who,{historicalImage:true});
 expect((await action(who,snapshot.fileId,'trash',0)).status).toBe(409);
 expect((await row(who,snapshot.fileId)).status).toBe('available');
 const archived=await file(who,{profile:true});
 await env.DB.prepare("UPDATE cloud_entities SET payload_json=? WHERE account_id=? AND entity_id=?").bind(JSON.stringify({row:{is_archived:{value:1}}}),who.accountId,archived.entityId).run();
 expect((await action(who,archived.fileId,'trash',0)).status).toBe(409);
 expect(new Uint8Array(await(await send(who,`/api/v1/files/${snapshot.fileId}`)).arrayBuffer())).toEqual(logo);
});
