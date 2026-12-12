import {env,exports} from 'cloudflare:workers';
import {applyD1Migrations} from 'cloudflare:test';
import {beforeAll,expect,test} from 'vitest';
import {register} from './auth-fixture.js';
import {sha256} from '../src/domain/protocol.js';
import {entitySchemas} from '../src/domain/entity-schema.js';
import {Imports} from '../src/domain/imports.js';
import {D1Imports} from '../src/adapters/d1-imports.js';
const origin='http://localhost:8787',uuid=()=>crypto.randomUUID();
const send=(who,path,body)=>exports.default.fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{Origin:origin,'Content-Type':'application/json',...(who?{Cookie:who.cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
async function user(){
 const email=`${uuid()}@example.invalid`,password='SyntheticImport91!';
 const reg=await register((path,body)=>send(null,path,body),{name:'Import test',email,password});expect(reg.status).toBe(200);await reg.arrayBuffer();
 const login=await send(null,'/api/auth/sign-in/email',{email,password});expect(login.status).toBe(200);const cookie=login.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');await login.arrayBuffer();return{cookie,...await(await send({cookie},'/api/v1/me')).json()};
}
const start=(who,body)=>send(who,'/api/v1/imports',body);
const session=(packetCount=3)=>({importId:uuid(),manifestHash:'ab'.repeat(32),packetCount});
const status=(who,id)=>send(who,`/api/v1/imports/${id}`);
const abort=(who,id,expectedRevision,operationId=uuid())=>send(who,`/api/v1/imports/${id}/abort`,{operationId,expectedRevision});
async function packet(who,id,index,bytes,hash){return exports.default.fetch(`${origin}/api/v1/imports/${id}/packets/${index}`,{method:'PUT',headers:{Origin:origin,Cookie:who.cookie,'Content-Type':'application/octet-stream','X-Packet-SHA256':hash??await sha256(bytes)},body:bytes});}
const count=async(table,who)=>(await env.DB.prepare(`SELECT count(*) n FROM ${table} WHERE account_id=?`).bind(who.accountId).first()).n;
function group(){
 const row={};for(const[field,definition]of Object.entries(entitySchemas.organizations.columns)){
  let value=definition.nullable?null:definition.type==='TEXT'?'':definition.type==='BLOB'?'':1;
  if(['logo_enabled','is_archived'].includes(field))value=0;
  row[field]={type:value===null?'null':definition.type==='INTEGER'?'integer':definition.type==='REAL'?'real':definition.type==='BLOB'?'blob':'text',value};
 }
 return{groupId:uuid(),operations:[{operationId:uuid(),entityId:uuid(),entityType:'organizations',operation:'upsert',baseVersion:0,revision:1,payloadSchema:1,payload:{row,references:{}}}]};
}
beforeAll(async()=>{await applyD1Migrations(env.DB,env.TEST_MIGRATIONS);});

test('raw hidden packets accept the exact byte bound and preserve idempotent start and packet receipts',async()=>{
 const who=await user(),input=session();expect((await start(who,session(0))).status).toBe(400);
 const first=await start(who,input);expect(first.status).toBe(201);const receipt=await first.json();
 const bytes=new Uint8Array(262144).fill(255);bytes[0]=0;bytes[1]=0xc3; // intentionally not UTF-8/JSON
 const accepted=await packet(who,input.importId,2,bytes);expect(accepted.status).toBe(200);const stored=await accepted.json();expect(stored.byteCount).toBe(262144);
 expect(await(await packet(who,input.importId,2,bytes)).json()).toEqual(stored);
 expect(await(await start(who,input)).json()).toEqual(receipt);
 expect(await(await status(who,input.importId)).json()).toMatchObject({state:'active',revision:1,receivedCount:1});
 const saved=await env.DB.prepare('SELECT payload FROM cloud_import_packets WHERE account_id=? AND import_id=? AND packet_index=2').bind(who.accountId,input.importId).first();expect(Uint8Array.from(saved.payload)).toEqual(bytes);
 const changed=bytes.slice();changed[5]^=1;expect((await packet(who,input.importId,2,changed)).status).toBe(409);
 expect((await packet(who,input.importId,0,bytes,'00'.repeat(32))).status).toBe(400);
 expect((await packet(who,input.importId,0,new Uint8Array(262145))).status).toBe(413);
 expect((await packet(who,input.importId,3,bytes)).status).toBe(409);
 expect((await start(who,{...input,packetCount:4})).status).toBe(409);
 for(const table of ['cloud_entities','cloud_groups','cloud_operations','cloud_heads','cloud_file_assets'])expect(await count(table,who)).toBe(0);
 const changes=await send(who,'/api/v1/sync/changes');expect((await changes.json()).groups).toEqual([]);
 expect((await send(who,`/api/v1/imports/${input.importId}/packets/2`)).status).toBe(404);
});

test('independent fragments can exceed one packet in total without entity decoding or publication',async()=>{
 const who=await user(),input=session(2);expect((await start(who,input)).status).toBe(201);
 const a=new Uint8Array(200000).fill(0xc3),b=new Uint8Array(200000).fill(0xa4);
 const responses=await Promise.all([packet(who,input.importId,0,a),packet(who,input.importId,1,b)]);expect(responses.map(r=>r.status)).toEqual([200,200]);
 expect(await(await status(who,input.importId)).json()).toMatchObject({receivedCount:2,revision:2,state:'active'});
 expect(await count('cloud_entities',who)).toBe(0);expect(await count('cloud_groups',who)).toBe(0);
 expect((await send(who,`/api/v1/imports/${input.importId}/finish`,{})).status).toBe(404);
});

test('account ownership isolates the same import ID and keeps foreign reads writes and aborts hidden',async()=>{
 const alice=await user(),bob=await user(),input=session();expect((await start(alice,input)).status).toBe(201);
 expect((await status(bob,input.importId)).status).toBe(404);expect((await packet(bob,input.importId,0,new Uint8Array([1]))).status).toBe(404);expect((await abort(bob,input.importId,0)).status).toBe(404);
 expect((await start(bob,{...input,manifestHash:'cd'.repeat(32)})).status).toBe(201);
 expect((await packet(alice,input.importId,0,new Uint8Array([1]))).status).toBe(200);
 expect((await(await status(bob,input.importId)).json()).receivedCount).toBe(0);
 expect((await send(null,`/api/v1/imports/${input.importId}`)).status).toBe(401);
});

test('concurrent starts have one account-local winner',async()=>{
 const who=await user(),a=session(),b=session();const results=await Promise.all([start(who,a),start(who,b)]);expect(results.map(r=>r.status).sort()).toEqual([201,409]);expect(await count('cloud_import_sessions',who)).toBe(1);
});

test('sync and initial import race atomically and abort releases the exclusion without changing cursors',async()=>{
 const who=await user(),input=session(),operations=group();
 const [imported,synced]=await Promise.all([start(who,input),send(who,'/api/v1/sync/operations',operations)]);
 expect(Number(imported.status===201)+Number(synced.status===200)).toBe(1);
 if(imported.status===201){
  expect(synced.status).toBe(409);expect(await count('cloud_groups',who)).toBe(0);expect((await abort(who,input.importId,0)).status).toBe(200);
  expect((await send(who,'/api/v1/sync/operations',operations)).status).toBe(200);
 }else expect(imported.status).toBe(409);
 expect((await start(who,session())).status).toBe(409);expect((await env.DB.prepare('SELECT cursor FROM cloud_heads WHERE account_id=?').bind(who.accountId).first()).cursor).toBe(1);
 const replay=await send(who,'/api/v1/sync/operations',operations);expect(replay.status).toBe(200);expect((await replay.json()).cursor).toBe(1);
});

test('abort CAS races packet insertion and terminal replay never renews an aborted identity',async()=>{
 const who=await user(),input=session(),operationId=uuid();expect((await start(who,input)).status).toBe(201);
 const [p,a]=await Promise.all([packet(who,input.importId,0,new Uint8Array([1,2,3])),abort(who,input.importId,0,operationId)]);
 let expected=0,receipt;
 if(a.status===200){expect(p.status).toBe(409);receipt=await a.json();}
 else{expect(a.status).toBe(409);expect(p.status).toBe(200);expected=1;const next=await abort(who,input.importId,expected,operationId);expect(next.status).toBe(200);receipt=await next.json();}
 expect(await(await abort(who,input.importId,expected,operationId)).json()).toEqual(receipt);
 expect((await abort(who,input.importId,expected+1,operationId)).status).toBe(409);
 expect((await start(who,input)).status).toBe(409);expect((await packet(who,input.importId,0,new Uint8Array([1,2,3]))).status).toBe(409);
 const latest=await(await status(who,input.importId)).json();expect(latest.state).toBe('aborted');expect(latest.revision).toBe(receipt.revision);
 expect((await start(who,session())).status).toBe(201);
});

test('unbound uploaded files survive abort and do not deadlock a fresh empty-account import',async()=>{
 const who=await user(),input=session();expect((await start(who,input)).status).toBe(201);
 const bytes=new TextEncoder().encode('%PDF-1.7\nSynthetic import staging\n%%EOF\n'),fileId=uuid();
 const reserved=await send(who,'/api/v1/files/reservations',{operationId:uuid(),files:[{fileId,role:'invoice_pdf',mimeType:'application/pdf',size:bytes.length,sha256:await sha256(bytes),binding:{mode:'staging',entityId:null}}]});expect(reserved.status).toBe(201);await reserved.arrayBuffer();
 const uploaded=await exports.default.fetch(`${origin}/api/v1/files/${fileId}/content`,{method:'PUT',headers:{Origin:origin,Cookie:who.cookie,'Content-Type':'application/pdf','X-Upload-Id':uuid()},body:bytes});expect(uploaded.status).toBe(200);await uploaded.arrayBuffer();
 expect((await abort(who,input.importId,0)).status).toBe(200);expect((await start(who,session())).status).toBe(201);expect(await count('cloud_file_assets',who)).toBe(1);expect(await count('cloud_file_blobs',who)).toBe(1);
 expect((await send(who,`/api/v1/files/${fileId}`)).status).toBe(404);
});

test('cursor history and legacy published files exclude first import even without entity rows',async()=>{
 const who=await user();await env.DB.prepare('INSERT INTO cloud_heads(account_id,cursor) VALUES(?,9)').bind(who.accountId).run();expect((await start(who,session())).status).toBe(409);
 const other=await user();await env.DB.prepare('INSERT INTO cloud_files(id,account_id,object_key,sha256,size,created_at) VALUES(?,?,?,?,1,?)').bind(uuid(),other.accountId,`${other.accountId}/${uuid()}`,'ab'.repeat(32),'2026-12-08').run();expect((await start(other,session())).status).toBe(409);
 expect(await count('cloud_import_sessions',who)).toBe(0);expect(await count('cloud_import_sessions',other)).toBe(0);
});

test('identical concurrent packets increment once and a failed request stream leaves no partial packet',async()=>{
 const who=await user(),input=session();expect((await start(who,input)).status).toBe(201);
 const bytes=new Uint8Array([0xc3,0xa4,0xff]),results=await Promise.all([packet(who,input.importId,0,bytes),packet(who,input.importId,0,bytes)]);
 expect(results.map(r=>r.status)).toEqual([200,200]);expect(await results[0].json()).toEqual(await results[1].json());
 let pulls=0;
 const body=new ReadableStream({pull(controller){if(pulls++===0)controller.enqueue(bytes.subarray(0,1));else controller.error(new Error('synthetic aborted import request'));}});
 const request=new Request(origin,{method:'PUT',headers:{'Content-Type':'application/octet-stream','X-Packet-SHA256':await sha256(bytes)},body});
 await expect(new Imports(new D1Imports(env.DB)).packet(who,input.importId,1,request)).rejects.toThrow('synthetic aborted import request');
 expect(await(await status(who,input.importId)).json()).toMatchObject({receivedCount:1,revision:1});expect(await count('cloud_import_packets',who)).toBe(1);
});
