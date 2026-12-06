import {env,exports} from 'cloudflare:workers';
import {applyD1Migrations} from 'cloudflare:test';
import {beforeAll,expect,test} from 'vitest';
import {register} from './auth-fixture.js';
import {sha256} from '../src/domain/protocol.js';
import {D1FileBindings} from '../src/adapters/d1-file-bindings.js';
import {D1FileTransfers} from '../src/adapters/d1-file-transfers.js';
import {FileBindings} from '../src/domain/file-bindings.js';
import {FileTransfers} from '../src/domain/file-transfers.js';
import {R2ObjectStore} from '../src/adapters/r2.js';
import images from './fixtures/images.json';
const origin='http://localhost:8787',uuid=()=>crypto.randomUUID();
const pdf=new TextEncoder().encode('%PDF-1.7\nSynthetic binding\n%%EOF\n');
const png=Uint8Array.from(atob(images.adam7),c=>c.charCodeAt(0));
const send=(who,path,body)=>exports.default.fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{Origin:origin,'Content-Type':'application/json',...(who?{Cookie:who.cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
async function user(){
 const email=`${uuid()}@example.invalid`,password='SyntheticBind92!';
 const reg=await register((path,body)=>send(null,path,body),{name:'Binding test',email,password});expect(reg.status).toBe(200);await reg.arrayBuffer();
 const login=await send(null,'/api/auth/sign-in/email',{email,password});expect(login.status).toBe(200);
 const cookie=login.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');await login.arrayBuffer();
 return{cookie,...await(await send({cookie},'/api/v1/me')).json()};
}
async function entity(who,{type='invoices',finalized=1,archived=0,tombstone=0}={}){
 const id=uuid();await env.DB.prepare('INSERT INTO cloud_entities(account_id,entity_id,entity_type,version,tombstone,finalized,payload_schema,payload_json) VALUES(?,?,?,1,?,?,1,?)')
  .bind(who.accountId,id,type,tombstone,finalized,JSON.stringify({row:{is_archived:{value:archived}}})).run();return id;
}
async function staging(who,{role='invoice_pdf',upload=true,content}={}){
 const fileId=uuid(),bytes=content??(role==='invoice_pdf'?pdf:png),mimeType=role==='invoice_pdf'?'application/pdf':'image/png';
 const metadata={fileId,role,mimeType,size:bytes.length,sha256:await sha256(bytes),binding:{mode:'staging',entityId:null}};
 const reserved=await send(who,'/api/v1/files/reservations',{operationId:uuid(),files:[metadata]});expect(reserved.status).toBe(201);await reserved.arrayBuffer();
 if(upload){const response=await exports.default.fetch(`${origin}/api/v1/files/${fileId}/content`,{method:'PUT',headers:{Origin:origin,Cookie:who.cookie,'Content-Type':mimeType,'X-Upload-Id':uuid()},body:bytes});expect(response.status).toBe(200);await response.arrayBuffer();}
 return{...metadata,bytes};
}
const bind=(who,fileId,entityId,{operationId=uuid(),expectedRevision=0}={})=>send(who,`/api/v1/files/${fileId}/bind`,{operationId,entityId,expectedRevision});
const row=(who,id)=>env.DB.prepare('SELECT * FROM cloud_file_assets WHERE account_id=? AND id=?').bind(who.accountId,id).first();
const metadata=(who,id)=>new D1FileTransfers(env.DB).metadata(who.accountId,id);
const count=async who=>(await env.DB.prepare('SELECT count(*) n FROM cloud_file_bindings WHERE account_id=?').bind(who.accountId).first()).n;
let legacy;
beforeAll(async()=>{
 // Construct real pre-0009 rows before adding the new trigger/table.
 await applyD1Migrations(env.DB,env.TEST_MIGRATIONS.slice(0,8));
 const who=await user(),target=await entity(who,{type:'organizations',finalized:0}),fileId=uuid();
 const reserved=await send(who,'/api/v1/files/reservations',{operationId:uuid(),files:[{fileId,role:'profile_logo',mimeType:'image/png',size:png.length,sha256:await sha256(png),binding:{mode:'existing',entityId:target}}]});expect(reserved.status).toBe(201);await reserved.arrayBuffer();
 const staged=await staging(who,{role:'profile_logo',upload:false});
 const live=await staging(who,{role:'profile_logo',upload:false}),liveTarget=await entity(who,{type:'organizations',finalized:0});
 // Construct synthetic already-verified legacy bytes without calling a newer
 // upload adapter against the intentionally old schema.
 const blob=await env.DB.prepare('SELECT * FROM cloud_file_blobs WHERE account_id=? AND sha256=?').bind(who.accountId,await sha256(png)).first();
 await env.FILES.put(blob.object_key,png);
 await env.DB.prepare("UPDATE cloud_file_blobs SET status='verified',verified_at=unixepoch()*1000 WHERE account_id=? AND id=?").bind(who.accountId,blob.id).run();
 // Pre-migration binding is a fixture of the old schema, not the new API.
 await env.DB.prepare("UPDATE cloud_file_assets SET entity_id=?,binding_state='bound',status='available' WHERE account_id=? AND id=?").bind(liveTarget,who.accountId,live.fileId).run();
 legacy={who,target,fileId,staged,live};
 await applyD1Migrations(env.DB,env.TEST_MIGRATIONS.slice(8));
});

test('migration preserves an occupied reserved slot and existing bound trash/restore',async()=>{
 const{who,target,fileId,staged,live}=legacy;
 expect((await row(who,fileId)).status).toBe('reserved');
 expect((await bind(who,staged.fileId,target)).status).toBe(409);
 expect((await row(who,staged.fileId)).binding_state).toBe('staged');expect(await count(who)).toBe(0);
 const deleted=await send(who,`/api/v1/files/${live.fileId}/trash`,{operationId:uuid(),expectedRevision:0});expect(deleted.status).toBe(200);await deleted.arrayBuffer();
 const restored=await send(who,`/api/v1/files/${live.fileId}/restore`,{operationId:uuid(),expectedRevision:1});expect(restored.status).toBe(200);await restored.arrayBuffer();
 expect(new Uint8Array(await(await send(who,`/api/v1/files/${live.fileId}`)).arrayBuffer())).toEqual(png);
});

test('verified staging publishes a final first binding once and replays its receipt before later state changes',async()=>{
 const who=await user(),file=await staging(who),entityId=await entity(who),operationId=uuid();
 expect((await send(who,`/api/v1/files/${file.fileId}`)).status).toBe(404);
 const before=await row(who,file.fileId),snapshot=await env.DB.prepare('SELECT * FROM cloud_entities WHERE account_id=? AND entity_id=?').bind(who.accountId,entityId).first();
 const blobs=(await env.DB.prepare('SELECT * FROM cloud_file_blobs WHERE account_id=?').bind(who.accountId).all()).results;
 const response=await bind(who,file.fileId,entityId,{operationId});expect(response.status).toBe(200);const receipt=await response.json();
 expect(receipt).toMatchObject({fileId:file.fileId,entityId,bindingState:'bound',status:'available',revision:1,sha256:file.sha256,size:file.size});
 const after=await row(who,file.fileId);for(const field of ['id','account_id','blob_id','role','mime_type','sha256','size','created_at'])expect(after[field]).toEqual(before[field]);
 expect(await env.DB.prepare('SELECT * FROM cloud_entities WHERE account_id=? AND entity_id=?').bind(who.accountId,entityId).first()).toEqual(snapshot);
 expect((await env.DB.prepare('SELECT * FROM cloud_file_blobs WHERE account_id=?').bind(who.accountId).all()).results).toEqual(blobs);
 expect(new Uint8Array(await(await send(who,`/api/v1/files/${file.fileId}`)).arrayBuffer())).toEqual(pdf);
 const trashed=await send(who,`/api/v1/files/${file.fileId}/trash`,{operationId:uuid(),expectedRevision:1});expect(trashed.status).toBe(200);await trashed.arrayBuffer();
 expect(await(await bind(who,file.fileId,entityId,{operationId})).json()).toEqual(receipt);
 expect((await row(who,file.fileId)).status).toBe('deleted');expect(await count(who)).toBe(1);
 expect((await bind(who,file.fileId,entityId,{operationId,expectedRevision:1})).status).toBe(409);
});

test('foreign files and foreign wrong-type or tombstoned target entities never bind',async()=>{
 const alice=await user(),bob=await user(),file=await staging(alice),own=await entity(alice),foreign=await entity(bob),wrong=await entity(alice,{type:'organizations'}),dead=await entity(alice,{tombstone:1});
 expect((await bind(bob,file.fileId,foreign)).status).toBe(404);
 for(const target of [foreign,wrong,dead,uuid()])expect((await bind(alice,file.fileId,target)).status).toBe(409);
 expect((await bind(alice,file.fileId,own,{expectedRevision:5})).status).toBe(409);
 expect((await row(alice,file.fileId)).binding_state).toBe('staged');expect(await count(alice)).toBe(0);
});

test('missing corrupt or merely present unverified canonical objects cannot publish',async()=>{
 const who=await user(),target=await entity(who),file=await staging(who),stored=await metadata(who,file.fileId);
 await env.FILES.delete(stored.object_key);expect((await bind(who,file.fileId,target)).status).toBe(409);
 const corrupt=pdf.slice();corrupt[12]^=1;await env.FILES.put(stored.object_key,corrupt);
 expect((await bind(who,file.fileId,target)).status).toBe(409);
 const unverified=await staging(who,{upload:false,content:new TextEncoder().encode('%PDF-1.7\nSynthetic unverified distinct blob\n%%EOF\n')}),missing=await metadata(who,unverified.fileId);await env.FILES.put(missing.object_key,unverified.bytes);
 expect((await bind(who,unverified.fileId,target)).status).toBe(409);
 expect(await count(who)).toBe(0);expect((await row(who,file.fileId)).binding_state).toBe('staged');
});

test('parallel target bindings use CAS and identical concurrent retries return the same receipt',async()=>{
 const who=await user(),file=await staging(who),a=await entity(who),b=await entity(who);
 const results=await Promise.all([bind(who,file.fileId,a),bind(who,file.fileId,b)]);expect(results.map(r=>r.status).sort()).toEqual([200,409]);
 const winner=await row(who,file.fileId);expect(winner.revision).toBe(1);expect(await count(who)).toBe(1);
 expect((await bind(who,file.fileId,winner.entity_id,{expectedRevision:1})).status).toBe(409);
 await expect(env.DB.prepare('UPDATE cloud_file_assets SET entity_id=? WHERE account_id=? AND id=?').bind(winner.entity_id===a?b:a,who.accountId,file.fileId).run()).rejects.toThrow();
 const another=await staging(who),target=await entity(who),operationId=uuid();
 const retries=await Promise.all([bind(who,another.fileId,target,{operationId}),bind(who,another.fileId,target,{operationId})]);
 expect(retries.map(r=>r.status)).toEqual([200,200]);expect(await retries[0].json()).toEqual(await retries[1].json());
});

test('parallel final slot claims roll back the loser and historical trash never permits replacement',async()=>{
 const who=await user(),a=await staging(who),b=await staging(who),target=await entity(who);
 const results=await Promise.all([bind(who,a.fileId,target),bind(who,b.fileId,target)]);expect(results.map(r=>r.status).sort()).toEqual([200,409]);
 const winner=results[0].status===200?a:b,loser=winner===a?b:a;
 expect((await row(who,loser.fileId)).binding_state).toBe('staged');expect(await count(who)).toBe(1);
 const deleted=await send(who,`/api/v1/files/${winner.fileId}/trash`,{operationId:uuid(),expectedRevision:1});expect(deleted.status).toBe(200);await deleted.arrayBuffer();
 expect((await bind(who,loser.fileId,target)).status).toBe(409);expect(await count(who)).toBe(1);
});

test('canonical-read races are rechecked atomically against live binding and checked metadata',async()=>{
 const who=await user(),file=await staging(who),target=await entity(who),repo=new D1FileBindings(env.DB),files=new D1FileTransfers(env.DB);
 const transfers=new FileTransfers({objects:new R2ObjectStore(env.FILES)});
 const raced=new FileBindings({bindings:repo,metadata:files,transfers:{verifyCanonical:async observed=>{
  await transfers.verifyCanonical(observed);await env.DB.prepare('UPDATE cloud_entities SET tombstone=1 WHERE account_id=? AND entity_id=?').bind(who.accountId,target).run();
 }}});
 await expect(raced.bind(who,file.fileId,{operationId:uuid(),entityId:target,expectedRevision:0})).rejects.toMatchObject({status:409});
 expect((await row(who,file.fileId)).binding_state).toBe('staged');expect(await count(who)).toBe(0);
 const image=await staging(who,{role:'profile_logo'}),profile=await entity(who,{type:'organizations',finalized:0});
 const changed=new FileBindings({bindings:repo,metadata:files,transfers:{verifyCanonical:async observed=>{
  await transfers.verifyCanonical(observed);await env.DB.prepare("UPDATE cloud_file_assets SET role='profile_signature' WHERE account_id=? AND id=?").bind(who.accountId,image.fileId).run();
 }}});
 await expect(changed.bind(who,image.fileId,{operationId:uuid(),entityId:profile,expectedRevision:0})).rejects.toMatchObject({status:409});
 expect((await row(who,image.fileId)).binding_state).toBe('staged');expect(await count(who)).toBe(0);
});

test('archived profile and final image snapshot can receive their first unchanged file binding',async()=>{
 const who=await user(),profile=await entity(who,{type:'organizations',finalized:0,archived:1}),invoice=await entity(who);
 for(const [role,target]of [['profile_logo',profile],['invoice_logo_snapshot',invoice],['invoice_signature',invoice]]){
  const file=await staging(who,{role});const response=await bind(who,file.fileId,target);expect(response.status).toBe(200);await response.arrayBuffer();
  expect(new Uint8Array(await(await send(who,`/api/v1/files/${file.fileId}`)).arrayBuffer())).toEqual(png);
 }
});
