import {env,exports} from 'cloudflare:workers';
import {applyD1Migrations} from 'cloudflare:test';
import {beforeAll,expect,test} from 'vitest';
import {register} from './auth-fixture.js';
import {canonical,sha256} from '../src/domain/protocol.js';
import {D1ImportValidation} from '../src/adapters/d1-import-validation.js';
import {ImportValidation} from '../src/domain/import-validation.js';
const origin='http://localhost:8787',uuid=()=>crypto.randomUUID(),encode=text=>new TextEncoder().encode(text);
const send=(who,path,body)=>exports.default.fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{Origin:origin,'Content-Type':'application/json',...(who?{Cookie:who.cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
async function user(){
 const email=`${uuid()}@example.invalid`,password='SyntheticContainer91!';
 const reg=await register((path,body)=>send(null,path,body),{name:'Container test',email,password});expect(reg.status).toBe(200);await reg.arrayBuffer();
 const login=await send(null,'/api/auth/sign-in/email',{email,password});expect(login.status).toBe(200);const cookie=login.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');await login.arrayBuffer();return{cookie,...await(await send({cookie},'/api/v1/me')).json()};
}
function concat(parts){const bytes=new Uint8Array(parts.reduce((n,p)=>n+p.length,0));let offset=0;for(const p of parts){bytes.set(p,offset);offset+=p.length;}return bytes;}
async function container(entries,{headerPatch={},headerText,descriptorText,descriptorPatch={},separator=10,extra=new Uint8Array()}={}){
 const magic=encode('TTCI1\n'),header={codec:'ttc-import-v1',entryCount:entries.length,totalBytes:entries.reduce((n,e)=>n+e.bytes.length,0),...headerPatch};
 const head=encode((headerText??canonical(header))+'\n'),parts=[magic,head],manifest=[magic,head];
 for(const [index,entry]of entries.entries()){
  const descriptor={entryId:entry.id??uuid(),entryType:entry.type??'file',byteLength:entry.bytes.length,sha256:await sha256(entry.bytes),...descriptorPatch};
  const line=encode((descriptorText?descriptorText(descriptor,index):canonical(descriptor))+'\n');manifest.push(line);parts.push(line,entry.bytes,new Uint8Array([separator]));
 }
 parts.push(extra);return{bytes:concat(parts),manifestHash:await sha256(concat(manifest)),entryCount:entries.length,totalBytes:header.totalBytes};
}
function packets(bytes,sizes=[]){const result=[];let offset=0,index=0;while(offset<bytes.length){const size=sizes[index++]??262144;result.push(bytes.slice(offset,offset+size));offset+=size;}return result;}
async function stage(who,data,{sizes=[],omitLast=false,manifestHash=data.manifestHash}={}){
 const parts=packets(data.bytes,sizes),importId=uuid();const s=await send(who,'/api/v1/imports',{importId,manifestHash,packetCount:parts.length});expect(s.status).toBe(201);await s.arrayBuffer();
 for(let index=0;index<parts.length-(omitLast?1:0);index++){
  const r=await put(who,importId,index,parts[index]);expect(r.status).toBe(200);await r.arrayBuffer();
 }return{importId,parts,revision:parts.length-(omitLast?1:0)};
}
const put=async(who,id,index,bytes)=>exports.default.fetch(`${origin}/api/v1/imports/${id}/packets/${index}`,{method:'PUT',headers:{Origin:origin,Cookie:who.cookie,'Content-Type':'application/octet-stream','X-Packet-SHA256':await sha256(bytes)},body:bytes});
const validate=(who,s,revision=s.revision)=>send(who,`/api/v1/imports/${s.importId}/validate/v1`,{expectedRevision:revision});
const count=async(table,who)=>(await env.DB.prepare(`SELECT count(*) n FROM ${table} WHERE account_id=?`).bind(who.accountId).first()).n;
const status=(who,s)=>send(who,`/api/v1/imports/${s.importId}`);
beforeAll(async()=>{await applyD1Migrations(env.DB,env.TEST_MIGRATIONS);});

test('fragmented large opaque bodies validate without normalization or publication and replay preserves the revision',async()=>{
 const who=await user(),body=new Uint8Array(700000).fill(255);body.set([0xc3,0xa4,0,10,13]);
 const data=await container([{bytes:body,type:'organizations'},{bytes:encode('{this is deliberately not entity JSON'),type:'file'}]);
 const s=await stage(who,data,{sizes:[1,2,7,31,200,262144,262144]});const before=await(await status(who,s)).json();
 const r=await validate(who,s);expect(r.status).toBe(200);const receipt=await r.json();expect(receipt).toMatchObject({importId:s.importId,codec:'ttc-import-v1',sessionRevision:s.revision,manifestHash:data.manifestHash,entryCount:2,totalBytes:data.totalBytes,containerIntegrity:'valid'});
 expect(await(await validate(who,s)).json()).toEqual(receipt);expect(await(await status(who,s)).json()).toEqual(before);
 expect(await count('cloud_import_validations',who)).toBe(1);expect(await count('cloud_import_validation_entries',who)).toBe(2);
 expect(await count('cloud_entities',who)).toBe(0);expect(await count('cloud_groups',who)).toBe(0);expect(await count('cloud_file_assets',who)).toBe(0);
 const stored=await env.DB.prepare('SELECT payload FROM cloud_import_packets WHERE account_id=? AND import_id=? AND packet_index=?').bind(who.accountId,s.importId,s.parts.length-1).first();expect(Uint8Array.from(stored.payload)).toEqual(s.parts.at(-1));
});

test('missing packets and stale observed revisions never produce a validation ledger',async()=>{
 const who=await user(),data=await container([{bytes:new Uint8Array(300000).fill(1)}]),s=await stage(who,data,{omitLast:true});
 expect((await validate(who,s)).status).toBe(409);expect(await count('cloud_import_validations',who)).toBe(0);
 expect((await put(who,s.importId,s.parts.length-1,s.parts.at(-1))).status).toBe(200);
 expect((await validate(who,s)).status).toBe(409);expect((await validate(who,s,s.parts.length)).status).toBe(200);
});

test('exact manifest bytes body hashes sizes separators and trailing data are enforced',async()=>{
 const fixtures=[
  [await container([{bytes:encode('raw')}]),'00'.repeat(32)],
  [await container([{bytes:encode('raw')}],{descriptorPatch:{sha256:'00'.repeat(32)}})],
  [await container([{bytes:encode('raw')}],{descriptorPatch:{byteLength:4}})],
  [await container([{bytes:encode('raw')}],{separator:13})],
  [await container([{bytes:encode('raw')}],{extra:new Uint8Array([0])})],
 ];
 for(const[data,hash]of fixtures){const who=await user(),s=await stage(who,data,{manifestHash:hash??data.manifestHash});expect((await validate(who,s)).status).toBe(400);expect(await count('cloud_import_validations',who)).toBe(0);expect(await count('cloud_import_validation_entries',who)).toBe(0);}
 const who=await user(),data=await container([{bytes:encode('raw')}]);data.bytes=data.bytes.slice(0,-2);const s=await stage(who,data);expect((await validate(who,s)).status).toBe(400);
});

test('noncanonical duplicate keys overlong metadata unsafe lengths and invalid descriptor identities fail closed',async()=>{
 const id=uuid(),fixtures=[
  await container([],{headerText:'{"codec":"ttc-import-v1","codec":"ttc-import-v1","entryCount":0,"totalBytes":0}'}),
  await container([],{headerText:' '+canonical({codec:'ttc-import-v1',entryCount:0,totalBytes:0})}),
  await container([],{headerText:' '.repeat(1024)}),
  await container([],{headerPatch:{totalBytes:9007199254740992}}),
  await container([{bytes:new Uint8Array()}],{descriptorPatch:{entryId:'not-a-uuid'}}),
  await container([{bytes:new Uint8Array()}],{descriptorPatch:{entryType:['file']}}),
  await container([{id,bytes:encode('a')},{id,bytes:encode('b')}]),
 ];
 for(const data of fixtures){const who=await user(),s=await stage(who,data);expect((await validate(who,s)).status).toBe(400);expect(await count('cloud_import_validations',who)).toBe(0);expect(await count('cloud_import_validation_entries',who)).toBe(0);}
});

test('parallel validation runs converge on one receipt and retain only the committed descriptor spool',async()=>{
 const who=await user(),data=await container([{bytes:encode('one')},{bytes:encode('two')}]),s=await stage(who,data);
 const results=await Promise.all([validate(who,s),validate(who,s)]);expect(results.map(r=>r.status)).toEqual([200,200]);expect(await results[0].json()).toEqual(await results[1].json());
 expect(await count('cloud_import_validations',who)).toBe(1);expect(await count('cloud_import_validation_entries',who)).toBe(2);
 const abort=await send(who,`/api/v1/imports/${s.importId}/abort`,{operationId:uuid(),expectedRevision:s.revision});expect(abort.status).toBe(200);
 expect((await validate(who,s)).status).toBe(409);expect((await(await status(who,s)).json()).state).toBe('aborted');
 expect(await new D1ImportValidation(env.DB).cached(who.accountId,s.importId,s.revision,'ttc-import-v1')).toBeNull();
});

test('abort between complete byte verification and SQL commit invalidates the run without deleting another run',async()=>{
 const who=await user(),data=await container([{bytes:encode('opaque')}]),s=await stage(who,data),repository=new D1ImportValidation(env.DB),raced=Object.create(repository);
 raced.finish=async(...args)=>{const a=await send(who,`/api/v1/imports/${s.importId}/abort`,{operationId:uuid(),expectedRevision:s.revision});expect(a.status).toBe(200);await a.arrayBuffer();return repository.finish(...args);};
 await expect(new ImportValidation(raced).validate(who,s.importId,{expectedRevision:s.revision})).rejects.toMatchObject({status:409});
 expect(await count('cloud_import_validations',who)).toBe(0);expect(await count('cloud_import_validation_entries',who)).toBe(0);
});

test('packet integrity is rechecked and cross-account or invalid revision requests cannot validate',async()=>{
 const who=await user(),other=await user(),data=await container([{bytes:encode('opaque')}]),s=await stage(who,data),repository=new D1ImportValidation(env.DB),corrupt=Object.create(repository);
 corrupt.packet=async(...args)=>{const row=await repository.packet(...args);const payload=Uint8Array.from(row.payload);payload[0]^=1;return{...row,payload};};
 await expect(new ImportValidation(corrupt).validate(who,s.importId,{expectedRevision:s.revision})).rejects.toMatchObject({status:400});
 expect((await validate(other,s)).status).toBe(404);expect((await validate(who,s,-1)).status).toBe(400);
 expect((await send(null,`/api/v1/imports/${s.importId}/validate/v1`,{expectedRevision:s.revision})).status).toBe(401);
 expect(await count('cloud_import_validations',who)).toBe(0);
});

test('an empty syntactic container validates structure without declaring an initialized empty account',async()=>{
 const who=await user(),data=await container([]),s=await stage(who,data);const r=await validate(who,s);expect(r.status).toBe(200);expect(await r.json()).toMatchObject({entryCount:0,totalBytes:0,containerIntegrity:'valid'});
 expect((await(await status(who,s)).json()).state).toBe('active');expect((await send(who,`/api/v1/imports/${s.importId}/finish`,{})).status).toBe(404);
});
