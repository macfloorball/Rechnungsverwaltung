import {env,exports} from 'cloudflare:workers';
import {applyD1Migrations} from 'cloudflare:test';
import {beforeAll,expect,test} from 'vitest';
import {register} from './auth-fixture.js';
import {canonical,sha256} from '../src/domain/protocol.js';
import {entitySchemas} from '../src/domain/entity-schema.js';
import {ENTITY_KEYS,ImportGraph} from '../src/domain/import-graph.js';
import {D1ImportGraph} from '../src/adapters/d1-import-graph.js';
import inventory from '../../inventory/schema-v16.json';
const origin='http://localhost:8787',uuid=()=>crypto.randomUUID(),encode=text=>new TextEncoder().encode(text);
const send=(who,path,body)=>exports.default.fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{Origin:origin,'Content-Type':'application/json',...(who?{Cookie:who.cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
async function user(){
 const email=`${uuid()}@example.invalid`,password='SyntheticGraph91!';const r=await register((path,body)=>send(null,path,body),{name:'Graph test',email,password});expect(r.status).toBe(200);await r.arrayBuffer();
 const l=await send(null,'/api/auth/sign-in/email',{email,password});expect(l.status).toBe(200);const cookie=l.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');await l.arrayBuffer();return{cookie,...await(await send({cookie},'/api/v1/me')).json()};
}
function entity(type,{id=uuid(),ids={},patch={},refs={}}={}){
 const row={},references={},schema=entitySchemas[type];
 for(const[field,definition]of Object.entries(schema.columns)){
  let value=definition.nullable?null:definition.type==='TEXT'?'':definition.type==='BLOB'?'':1;
  if(['is_archived','logo_enabled'].includes(field))value=0;if(field==='weekday')value=0;if(field==='year')value=2026;
  if(['invoice_date','training_date','start_date','weekly_plan_date','month_start'].includes(field)&&!definition.nullable)value='2026-12-01';if(field==='status')value='planned';
  if(Object.hasOwn(schema.references,field)){const target=Object.hasOwn(refs,field)?refs[field]:ids[schema.references[field]];references[field]=target??null;value=target?1:null;}
  if(Object.hasOwn(patch,field))value=patch[field];row[field]={type:value===null?'null':definition.type==='INTEGER'?'integer':definition.type==='REAL'?'real':definition.type==='BLOB'?'blob':'text',value};
 }
 return{bodySchema:1,payloadSchema:1,entityId:id,entityType:type,payload:{row,references}};
}
const selected=(value,{raw,entryId=uuid()}={})=>({entryId,type:value.entityType,bytes:encode(raw??JSON.stringify(value))});
function concat(parts){const bytes=new Uint8Array(parts.reduce((n,p)=>n+p.length,0));let at=0;for(const p of parts){bytes.set(p,at);at+=p.length;}return bytes;}
async function stage(who,entries,{semantic=true}={}){
 const magic=encode('TTCI1\n'),head=encode(canonical({codec:'ttc-import-v1',entryCount:entries.length,totalBytes:entries.reduce((n,e)=>n+e.bytes.length,0)})+'\n'),parts=[magic,head],manifest=[magic,head];
 for(const e of entries){const line=encode(canonical({entryId:e.entryId??uuid(),entryType:e.type,byteLength:e.bytes.length,sha256:await sha256(e.bytes)})+'\n');parts.push(line,e.bytes,new Uint8Array([10]));manifest.push(line);}
 const bytes=concat(parts),n=Math.ceil(bytes.length/262144),importId=uuid();const s=await send(who,'/api/v1/imports',{importId,manifestHash:await sha256(concat(manifest)),packetCount:n});expect(s.status).toBe(201);await s.arrayBuffer();
 const packetHashes=[];
 for(let i=0;i<n;i++){const p=bytes.slice(i*262144,(i+1)*262144),hash=await sha256(p);packetHashes.push(hash);const r=await exports.default.fetch(`${origin}/api/v1/imports/${importId}/packets/${i}`,{method:'PUT',headers:{Origin:origin,Cookie:who.cookie,'Content-Type':'application/octet-stream','X-Packet-SHA256':hash},body:p});expect(r.status).toBe(200);await r.arrayBuffer();}
 const proof=await send(who,`/api/v1/imports/${importId}/validate/v1`,{expectedRevision:n});expect(proof.status).toBe(200);await proof.arrayBuffer();
 if(semantic){const r=await send(who,`/api/v1/imports/${importId}/validate/entities/v1`,{expectedRevision:n});expect(r.status,await r.clone().text()).toBe(200);await r.arrayBuffer();}
 return{importId,revision:n,packetHashes};
}
const validate=(who,s)=>send(who,`/api/v1/imports/${s.importId}/validate/graph/v1`,{expectedRevision:s.revision});
const count=async(table,who)=>(await env.DB.prepare(`SELECT count(*) n FROM ${table} WHERE account_id=?`).bind(who.accountId).first()).n;
function org(id=uuid(),local=1,patch={}){return entity('organizations',{id,patch:{id:local,...patch}});}
beforeAll(async()=>{await applyD1Migrations(env.DB,env.TEST_MIGRATIONS);});

test('ordered graph primary keys stay identical to schema-v16 and local journal keys',()=>{
 const expected=Object.fromEntries(Object.keys(entitySchemas).map(type=>[type,inventory.tables[type].columns.filter(c=>c.pk).sort((a,b)=>a.pk-b.pk).map(c=>c.name)]));
 expect(ENTITY_KEYS).toEqual(expected);
});

test('forward references across all ten types and nullable archive links validate without publication',async()=>{
 const who=await user(),ids=Object.fromEntries(Object.keys(entitySchemas).map(type=>[type,uuid()]));
 const values=Object.keys(entitySchemas).map(type=>entity(type,{id:ids[type],ids,
  patch:type==='organizations'?{is_archived:1}:type==='invoices'?{is_preview:0,invoice_snapshot_json:' { "historic":1,"historic":2 } '}: {},
  refs:type==='trainings'?{weekly_plan_id:null}:type==='invoice_items'?{training_id:null}: {},
 }));
 const entries=values.reverse().map(v=>selected(v));entries.push({type:'file',bytes:new Uint8Array([255,0,10])});
 const s=await stage(who,entries),r=await validate(who,s);expect(r.status,await r.clone().text()).toBe(200);const receipt=await r.json();expect(receipt).toMatchObject({referenceGraph:'valid',localKeys:'valid',entityCount:10,businessUniqueness:'not_checked',fileSemantics:'not_checked'});
 expect(await(await validate(who,s)).json()).toEqual(receipt);expect(await count('cloud_import_graph_nodes',who)).toBe(10);expect(await count('cloud_entities',who)).toBe(0);expect(await count('cloud_groups',who)).toBe(0);
 const nodes=(await env.DB.prepare('SELECT entity_type,local_key FROM cloud_import_graph_nodes WHERE account_id=?').bind(who.accountId).all()).results;
 expect(nodes.find(n=>n.entity_type==='organizations').local_key).toBe('[1]');expect(nodes.find(n=>n.entity_type==='invoice_number_retired').local_key).toBe('[1,2026,1]');
 expect((await env.DB.prepare('SELECT packet_hash FROM cloud_import_packets WHERE account_id=? AND import_id=? ORDER BY packet_index').bind(who.accountId,s.importId).all()).results.map(p=>p.packet_hash)).toEqual(s.packetHashes);
 expect((await(await send(who,`/api/v1/imports/${s.importId}`)).json()).state).toBe('active');
 await expect(env.DB.prepare('UPDATE cloud_import_graph_validations SET entity_run_id=? WHERE account_id=?').bind(uuid(),who.accountId).run()).rejects.toThrow();
 await expect(env.DB.prepare('DELETE FROM cloud_import_graph_nodes WHERE account_id=?').bind(who.accountId).run()).rejects.toThrow();
});

test.each(['missing','wrong-type','wrong-local-value'])('reference gate rejects %s independently of entry order',async mode=>{
 const who=await user(),organization=org(),activity=entity('activity_types',{ids:{organizations:organization.entityId}});
 if(mode==='missing')activity.payload.references.organization_id=uuid();
 if(mode==='wrong-type')activity.payload.references.organization_id=activity.entityId;
 if(mode==='wrong-local-value')activity.payload.row.organization_id.value=2;
 const s=await stage(who,[selected(activity),selected(organization)]);expect((await validate(who,s)).status).toBe(400);
 expect(await count('cloud_import_graph_validations',who)).toBe(0);expect(await count('cloud_import_graph_nodes',who)).toBe(0);expect(await count('cloud_import_graph_edges',who)).toBe(0);
});

test('correct UUID and FK values cannot cross profile UUID boundaries',async()=>{
 const who=await user(),a=org(),b=org(uuid(),2),activity=entity('activity_types',{ids:{organizations:b.entityId},patch:{id:7,organization_id:2}});
 const training=entity('trainings',{ids:{organizations:a.entityId,activity_types:activity.entityId},patch:{id:3,activity_type_id:7},refs:{weekly_plan_id:null}});
 const s=await stage(who,[selected(training),selected(activity),selected(b),selected(a)]);expect((await validate(who,s)).status).toBe(400);expect(await count('cloud_import_graph_validations',who)).toBe(0);
});

test('scalar local PKs are unique per type even across different profiles',async()=>{
 const who=await user(),a=org(),b=org(uuid(),2);
 const first=entity('activity_types',{ids:{organizations:a.entityId}}),second=entity('activity_types',{ids:{organizations:b.entityId},patch:{organization_id:2}});
 const s=await stage(who,[selected(a),selected(first),selected(b),selected(second)]);expect((await validate(who,s)).status).toBe(400);expect(await count('cloud_import_graph_nodes',who)).toBe(0);
});

test.each(['weekly_plan_months','invoice_counters','invoice_number_retired','invoice_number_legacy_floors'])('composite PK collision is detected for %s',async type=>{
 const who=await user(),organization=org(),a=entity(type,{ids:{organizations:organization.entityId}}),b=entity(type,{ids:{organizations:organization.entityId}});
 const s=await stage(who,[selected(a),selected(organization),selected(b)]);expect((await validate(who,s)).status).toBe(400);expect(await count('cloud_import_graph_nodes',who)).toBe(0);
});

test('parsed numeric aliases match FK integers and collide with the same local PK',async()=>{
 const who=await user(),organization=org(),activity=entity('activity_types',{ids:{organizations:organization.entityId}});
 const raw=JSON.stringify(organization).replace('"id":{"type":"integer","value":1}', '"id":{"type":"integer","value":1e0}');
 expect(raw).toContain('"value":1e0');
 const s=await stage(who,[selected(activity),selected(organization,{raw})]);expect((await validate(who,s)).status).toBe(200);
 const other=await user(),duplicate=org();const t=await stage(other,[selected(organization),selected(duplicate,{raw:JSON.stringify(duplicate).replace('"id":{"type":"integer","value":1}', '"id":{"type":"integer","value":1.0}')})]);
 expect((await validate(other,t)).status).toBe(400);expect(await count('cloud_import_graph_validations',other)).toBe(0);
});

test('current semantic proof and account ownership are required and abort invalidates replay',async()=>{
 const who=await user(),other=await user(),s=await stage(who,[selected(org())],{semantic:false});
 expect((await validate(who,s)).status).toBe(409);expect((await validate(other,s)).status).toBe(404);
 const e=await send(who,`/api/v1/imports/${s.importId}/validate/entities/v1`,{expectedRevision:s.revision});expect(e.status).toBe(200);await e.arrayBuffer();expect((await validate(who,s)).status).toBe(200);
 expect((await send(who,`/api/v1/imports/${s.importId}/abort`,{operationId:uuid(),expectedRevision:s.revision})).status).toBe(200);expect((await validate(who,s)).status).toBe(409);
});

test('parallel graph runs converge and only their own uncommitted metadata is cleaned',async()=>{
 const who=await user(),organization=org(),activity=entity('activity_types',{ids:{organizations:organization.entityId}}),s=await stage(who,[selected(activity),selected(organization)]);
 const results=await Promise.all([validate(who,s),validate(who,s)]);expect(results.map(r=>r.status)).toEqual([200,200]);expect(await results[0].json()).toEqual(await results[1].json());
 expect(await count('cloud_import_graph_validations',who)).toBe(1);expect(await count('cloud_import_graph_nodes',who)).toBe(2);expect(await count('cloud_import_graph_edges',who)).toBe(1);
});

test('abort and proof-chain mismatch after complete extraction reject the final ledger',async()=>{
 for(const mode of ['abort','semantic-proof','container-proof']){
  const who=await user(),s=await stage(who,[selected(org())]),repo=new D1ImportGraph(env.DB),raced=Object.create(repo);
  raced.finishGraph=async(accountId,importId,revision,proof,run,n)=>{
   if(mode==='abort'){const a=await send(who,`/api/v1/imports/${s.importId}/abort`,{operationId:uuid(),expectedRevision:s.revision});expect(a.status).toBe(200);await a.arrayBuffer();}
   if(mode==='semantic-proof')proof={...proof,run_id:uuid()};if(mode==='container-proof')proof={...proof,attempt_id:uuid()};
   return repo.finishGraph(accountId,importId,revision,proof,run,n);
  };
  await expect(new ImportGraph(raced).validate(who,s.importId,{expectedRevision:s.revision})).rejects.toMatchObject({status:409});
  expect(await count('cloud_import_graph_validations',who)).toBe(0);expect(await count('cloud_import_graph_nodes',who)).toBe(0);expect(await count('cloud_import_graph_edges',who)).toBe(0);
 }
});

test('syntactically empty graph remains active and files are not graph entities',async()=>{
 const who=await user(),s=await stage(who,[{type:'file',bytes:encode('opaque, not an entity')}]);const r=await validate(who,s);expect(r.status).toBe(200);expect(await r.json()).toMatchObject({entityCount:0,referenceGraph:'valid',fileSemantics:'not_checked'});expect(await count('cloud_entities',who)).toBe(0);
});
