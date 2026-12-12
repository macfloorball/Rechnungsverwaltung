import {env,exports} from 'cloudflare:workers';
import {applyD1Migrations} from 'cloudflare:test';
import {beforeAll,expect,test} from 'vitest';
import {register} from './auth-fixture.js';
import {canonical,sha256} from '../src/domain/protocol.js';
import {entitySchemas} from '../src/domain/entity-schema.js';
import {D1ImportEntities} from '../src/adapters/d1-import-entities.js';
import {ImportEntities,MAX_ENTITY_DECODE_BYTES} from '../src/domain/import-entities.js';
const origin='http://localhost:8787',uuid=()=>crypto.randomUUID(),encode=text=>new TextEncoder().encode(text);
const send=(who,path,body)=>exports.default.fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{Origin:origin,'Content-Type':'application/json',...(who?{Cookie:who.cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
async function user(){
 const email=`${uuid()}@example.invalid`,password='SyntheticEntity91!';const r=await register((path,body)=>send(null,path,body),{name:'Entity test',email,password});expect(r.status).toBe(200);await r.arrayBuffer();
 const l=await send(null,'/api/auth/sign-in/email',{email,password});expect(l.status).toBe(200);const cookie=l.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');await l.arrayBuffer();return{cookie,...await(await send({cookie},'/api/v1/me')).json()};
}
function payload(type,patch={},ids={}){
 const schema=entitySchemas[type],row={},references={};
 for(const[field,definition]of Object.entries(schema.columns)){
  let value=definition.nullable?null:definition.type==='TEXT'?'':definition.type==='BLOB'?'':1;
  if(['is_archived','logo_enabled'].includes(field))value=0;if(field==='weekday')value=0;if(field==='year')value=2026;
  if(['invoice_date','training_date','start_date','weekly_plan_date','month_start'].includes(field)&&!definition.nullable)value='2026-12-01';
  if(field==='status')value='planned';
  if(Object.hasOwn(schema.references,field)){const target=ids[schema.references[field]];references[field]=target??null;value=target?1:null;}
  if(Object.hasOwn(patch,field))value=patch[field];
  row[field]={type:value===null?'null':definition.type==='INTEGER'?'integer':definition.type==='REAL'?'real':definition.type==='BLOB'?'blob':'text',value};
 }
 return{row,references};
}
function envelope(type,{id=uuid(),patch={},ids={}}={}){return{bodySchema:1,payloadSchema:1,entityId:id,entityType:type,payload:payload(type,patch,ids)};}
function concat(parts){const bytes=new Uint8Array(parts.reduce((n,p)=>n+p.length,0));let at=0;for(const p of parts){bytes.set(p,at);at+=p.length;}return bytes;}
async function stage(who,entries,{containerProof=true}={}){
 const magic=encode('TTCI1\n'),header=encode(canonical({codec:'ttc-import-v1',entryCount:entries.length,totalBytes:entries.reduce((n,e)=>n+e.bytes.length,0)})+'\n'),parts=[magic,header],manifest=[magic,header];
 for(const e of entries){const line=encode(canonical({entryId:e.entryId??uuid(),entryType:e.type,byteLength:e.bytes.length,sha256:await sha256(e.bytes)})+'\n');parts.push(line,e.bytes,new Uint8Array([10]));manifest.push(line);}
 const bytes=concat(parts),packetCount=Math.ceil(bytes.length/262144),importId=uuid();const start=await send(who,'/api/v1/imports',{importId,manifestHash:await sha256(concat(manifest)),packetCount});expect(start.status).toBe(201);await start.arrayBuffer();
 for(let i=0;i<packetCount;i++){const p=bytes.slice(i*262144,(i+1)*262144);const r=await exports.default.fetch(`${origin}/api/v1/imports/${importId}/packets/${i}`,{method:'PUT',headers:{Origin:origin,Cookie:who.cookie,'Content-Type':'application/octet-stream','X-Packet-SHA256':await sha256(p)},body:p});expect(r.status).toBe(200);await r.arrayBuffer();}
 if(containerProof){const r=await send(who,`/api/v1/imports/${importId}/validate/v1`,{expectedRevision:packetCount});expect(r.status).toBe(200);await r.arrayBuffer();}
 return{importId,revision:packetCount};
}
const entry=(type,value,entryId)=>({type,entryId,bytes:encode(typeof value==='string'?value:JSON.stringify(value))});
const validate=(who,s)=>send(who,`/api/v1/imports/${s.importId}/validate/entities/v1`,{expectedRevision:s.revision});
const count=async(table,who)=>(await env.DB.prepare(`SELECT count(*) n FROM ${table} WHERE account_id=?`).bind(who.accountId).first()).n;
beforeAll(async()=>{await applyD1Migrations(env.DB,env.TEST_MIGRATIONS);});

test('all entity schemas reuse strict payload rules with independent entry IDs and no publication',async()=>{
 const who=await user(),ids=Object.fromEntries(Object.keys(entitySchemas).map(t=>[t,uuid()]));
 const entries=Object.keys(entitySchemas).map(type=>entry(type,envelope(type,{id:ids[type],ids})));entries.push({type:'file',bytes:new Uint8Array([255,0,10])});
 const s=await stage(who,entries),r=await validate(who,s);expect(r.status,await r.clone().text()).toBe(200);const receipt=await r.json();expect(receipt).toMatchObject({entityCount:10,unvalidatedFileCount:1,entityPayloads:'valid',referenceGraph:'not_checked',fileSemantics:'not_checked'});
 expect(await(await validate(who,s)).json()).toEqual(receipt);expect(await count('cloud_entities',who)).toBe(0);expect(await count('cloud_groups',who)).toBe(0);
 expect(await count('cloud_import_entity_checks',who)).toBe(10);expect(await count('cloud_import_entity_validations',who)).toBe(1);
 const state=await send(who,`/api/v1/imports/${s.importId}`);expect(await state.json()).toMatchObject({state:'active',revision:s.revision});
 await expect(env.DB.prepare('UPDATE cloud_import_entity_validations SET container_attempt_id=? WHERE account_id=?').bind(uuid(),who.accountId).run()).rejects.toThrow();
});

test('large BLOB and escaped historical snapshot strings remain exact across packets',async()=>{
 const who=await user(),snapshot=' { "historical": "ä\\n\\u00fc", "historical": "legacy duplicate retained", "text": "'+('x'.repeat(300000))+'" } ';
 const value=envelope('organizations',{patch:{logo_data:'ab'.repeat(2000000),signature_json:snapshot}}),raw=JSON.stringify(value,null,2);
 const s=await stage(who,[entry('organizations',raw)]),r=await validate(who,s);expect(r.status,await r.clone().text()).toBe(200);
 expect(value.payload.row.signature_json.value).toBe(snapshot);
 const descriptor=await env.DB.prepare('SELECT sha256 FROM cloud_import_validation_entries WHERE account_id=? AND import_id=?').bind(who.accountId,s.importId).first();
 expect(descriptor.sha256).toBe(await sha256(encode(raw)));
});

test('body schema versions types booleans dates and reference scalars are rejected without a proof',async()=>{
 const fixtures=[];
 let e=envelope('organizations');e.bodySchema=true;fixtures.push(entry('organizations',e));
 e=envelope('organizations');e.payload.row.is_archived.value=2;fixtures.push(entry('organizations',e));
 e=envelope('organizations');e.entityType='invoices';fixtures.push(entry('organizations',e));
 const ids={organizations:uuid()};e=envelope('trainings',{ids,patch:{training_date:'2026-02-31'}});fixtures.push(entry('trainings',e));
 e=envelope('activity_types',{ids});e.payload.references.organization_id='invalid';fixtures.push(entry('activity_types',e));
 for(const selected of fixtures){const who=await user(),s=await stage(who,[selected]);expect((await validate(who,s)).status).toBe(400);expect(await count('cloud_import_entity_validations',who)).toBe(0);expect(await count('cloud_import_entity_checks',who)).toBe(0);}
});

test('duplicate structural keys including escaped aliases and entity UUIDs across types are rejected',async()=>{
 const value=envelope('organizations'),text=JSON.stringify(value),duplicate=text.replace('"bodySchema":1','"bodySchema":1,"body\\u0053chema":1');
 for(const entries of [[entry('organizations',duplicate)],[entry('organizations',envelope('organizations',{id:value.entityId})),entry('invoices',envelope('invoices',{id:value.entityId,ids:{organizations:uuid()}}))]]){
  const who=await user(),s=await stage(who,entries);expect((await validate(who,s)).status).toBe(400);expect(await count('cloud_import_entity_validations',who)).toBe(0);expect(await count('cloud_import_entity_checks',who)).toBe(0);
 }
});

test('missing current container proof and aborted session cannot acquire semantic validity',async()=>{
 const who=await user(),other=await user(),s=await stage(who,[entry('organizations',envelope('organizations'))],{containerProof:false});
 expect((await validate(who,s)).status).toBe(409);expect((await validate(other,s)).status).toBe(404);
 expect((await send(who,`/api/v1/imports/${s.importId}/validate/v1`,{expectedRevision:s.revision})).status).toBe(200);
 expect((await validate(who,s)).status).toBe(200);expect((await send(who,`/api/v1/imports/${s.importId}/abort`,{operationId:uuid(),expectedRevision:s.revision})).status).toBe(200);
 expect((await validate(who,s)).status).toBe(409);
});

test('parallel runs converge and abort during SQL finalization rejects the complete older run',async()=>{
 const who=await user(),s=await stage(who,[entry('organizations',envelope('organizations'))]);
 const results=await Promise.all([validate(who,s),validate(who,s)]);expect(results.map(r=>r.status)).toEqual([200,200]);expect(await results[0].json()).toEqual(await results[1].json());expect(await count('cloud_import_entity_checks',who)).toBe(1);
 const second=await user(),t=await stage(second,[entry('organizations',envelope('organizations'))]),repo=new D1ImportEntities(env.DB),raced=Object.create(repo);
 raced.finishEntities=async(...args)=>{const a=await send(second,`/api/v1/imports/${t.importId}/abort`,{operationId:uuid(),expectedRevision:t.revision});expect(a.status).toBe(200);await a.arrayBuffer();return repo.finishEntities(...args);};
 await expect(new ImportEntities(raced).validate(second,t.importId,{expectedRevision:t.revision})).rejects.toMatchObject({status:409});expect(await count('cloud_import_entity_validations',second)).toBe(0);expect(await count('cloud_import_entity_checks',second)).toBe(0);
});

test('entity decode cap is explicit 413 while opaque file bodies are not decoded as entities',async()=>{
 const who=await user(),bytes=new Uint8Array(MAX_ENTITY_DECODE_BYTES+1).fill(32),s=await stage(who,[{type:'organizations',bytes}]);
 const r=await validate(who,s);expect(r.status).toBe(413);expect(await r.json()).toEqual({error:'entity_decode_limit_exceeded'});expect(await count('cloud_import_entity_validations',who)).toBe(0);
});

test('deep or globally wide body and snapshot structures fail before object materialization',async()=>{
 const wide=JSON.stringify(Array.from({length:200},()=>Array.from({length:200},()=>0)));
 const fixtures=[entry('organizations','['.repeat(40)+'0'+']'.repeat(40)),entry('organizations',wide),entry('organizations',envelope('organizations',{patch:{signature_json:'{"branches":'+wide+'}'}}))];
 for(const selected of fixtures){const who=await user(),s=await stage(who,[selected]);expect((await validate(who,s)).status).toBe(413);expect(await count('cloud_import_entity_validations',who)).toBe(0);}
});
