import { env, exports } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { beforeAll, expect, test } from "vitest";
import { register } from "./auth-fixture.js";
import { D1FileReservations } from "../src/adapters/d1-file-reservations.js";
import { NORMAL_FILE_RETENTION_MS, reserveFiles } from "../src/domain/file-reservations.js";

const origin="http://localhost:8787",uuid=()=>crypto.randomUUID();
const repository=new D1FileReservations(env.DB);
const request=(path,body,cookie)=>exports.default.fetch(origin+path,{
  method:body===undefined?"GET":"POST",headers:{Origin:origin,"Content-Type":"application/json",...(cookie?{Cookie:cookie}:{})},
  ...(body===undefined?{}:{body:JSON.stringify(body)}),
});
async function user(){
  const credentials={name:"Synthetic files",email:`${uuid()}@example.invalid`,password:"SyntheticFilesPassword92!"};
  const registration=await register((path,body)=>request(path,body),credentials);
  expect(registration.status).toBe(200);await registration.arrayBuffer();
  const login=await request("/api/auth/sign-in/email",{email:credentials.email,password:credentials.password});
  expect(login.status).toBe(200);
  const cookie=login.headers.getSetCookie().map(value=>value.split(";")[0]).join("; ");await login.arrayBuffer();
  const me=await request("/api/v1/me",undefined,cookie);expect(me.status).toBe(200);
  return me.json();
}
const file=(patch={})=>({fileId:uuid(),role:"invoice_pdf",mimeType:"application/pdf",size:100,sha256:"ab".repeat(32),binding:{mode:"staging",entityId:null},...patch});
const batch=(...files)=>({operationId:uuid(),files});
const reserve=(who,body)=>reserveFiles({accountId:who.accountId},body,repository);
async function entity(who,type,{finalized=0,archived=0,id=uuid()}={}){
  await env.DB.prepare("INSERT INTO cloud_entities(account_id,entity_id,entity_type,version,tombstone,finalized,payload_schema,payload_json) VALUES(?,?,?,1,0,?,1,?)")
    .bind(who.accountId,id,type,finalized,JSON.stringify({row:{is_archived:{type:"integer",value:archived}}})).run();
  return id;
}
const count=async(table,accountId)=>(await env.DB.prepare(`SELECT count(*) AS n FROM ${table} WHERE account_id=?`).bind(accountId).first()).n;
beforeAll(async()=>{await applyD1Migrations(env.DB,env.TEST_MIGRATIONS);});

test("staging reserves stable file IDs, ordered receipts and private account-local dedupe",async()=>{
  const who=await user(),body=batch(file(),file());
  const receipt=await reserve(who,body);
  expect(receipt.files.map(value=>value.fileId)).toEqual(body.files.map(value=>value.fileId));
  expect(receipt.files[0].blobId).toBe(receipt.files[1].blobId);
  expect(receipt.files.every(value=>value.status==="reserved"&&value.bindingState==="staged")).toBe(true);
  expect(await count("cloud_file_blobs",who.accountId)).toBe(1);
  expect(await reserve(who,body)).toEqual(receipt);
  await expect(reserve(who,{...body,files:[...body.files].reverse()})).rejects.toMatchObject({status:409});
  const changed=structuredClone(body);changed.files[0].size++;
  await expect(reserve(who,changed)).rejects.toMatchObject({status:409});
  const blob=await env.DB.prepare("SELECT object_key FROM cloud_file_blobs WHERE account_id=?").bind(who.accountId).first();
  expect(blob.object_key.startsWith(who.accountId+"/")).toBe(true);
  expect(JSON.stringify(receipt)).not.toContain(blob.object_key);
  await env.DB.prepare("UPDATE cloud_file_generations SET status='verified',verified_at=1 WHERE account_id=?").bind(who.accountId).run();
  expect(await repository.findAvailable(who.accountId,body.files[0].fileId)).toBeNull();
  await expect(env.DB.prepare("UPDATE cloud_file_assets SET status='available' WHERE account_id=? AND id=?").bind(who.accountId,body.files[0].fileId).run()).rejects.toThrow();
});

test("binding checks real account and type while first final/archive files remain importable",async()=>{
  const alice=await user(),bob=await user();
  const invoice=await entity(alice,"invoices",{finalized:1}),profile=await entity(alice,"organizations",{archived:1});
  const before=await env.DB.prepare("SELECT payload_json,version FROM cloud_entities WHERE account_id=? AND entity_id=?").bind(alice.accountId,invoice).first();
  const historical=file({binding:{mode:"existing",entityId:invoice}});
  const receipt=await reserve(alice,batch(historical));expect(receipt.files[0].bindingState).toBe("bound");
  expect(await env.DB.prepare("SELECT payload_json,version FROM cloud_entities WHERE account_id=? AND entity_id=?").bind(alice.accountId,invoice).first()).toEqual(before);
  await reserve(alice,batch(file({role:"profile_logo",mimeType:"image/png",binding:{mode:"existing",entityId:profile}})));
  await expect(reserve(alice,batch(file({sha256:"cd".repeat(32),binding:{mode:"existing",entityId:invoice}})))).rejects.toMatchObject({status:409});
  await expect(env.DB.prepare("UPDATE cloud_file_assets SET sha256=? WHERE account_id=? AND id=?").bind("ef".repeat(32),alice.accountId,historical.fileId).run()).rejects.toThrow();
  await expect(reserve(bob,batch(file({binding:{mode:"existing",entityId:invoice}})))).rejects.toMatchObject({status:409});
  await expect(reserve(alice,batch(file({binding:{mode:"existing",entityId:profile}})))).rejects.toMatchObject({status:409});
  await expect(reserve(alice,batch(file({binding:{mode:"existing",entityId:uuid()}})))).rejects.toMatchObject({status:409});
});

test("concurrent dedupe shares one blob but never crosses account boundaries",async()=>{
  const alice=await user(),bob=await user();
  const one=batch(file()),two=batch(file());
  const receipts=await Promise.all([reserve(alice,one),reserve(alice,two)]);
  expect(receipts[0].files[0].blobId).toBe(receipts[1].files[0].blobId);
  expect(await count("cloud_file_blobs",alice.accountId)).toBe(1);
  const foreign=await reserve(bob,one);
  expect(foreign.files[0].blobId).not.toBe(receipts[0].files[0].blobId);
  expect(await repository.findAvailable(bob.accountId,two.files[0].fileId)).toBeNull();
  const duplicate=await Promise.all([reserve(alice,two),reserve(alice,two)]);
  expect(duplicate[0]).toEqual(duplicate[1]);
  expect(await count("cloud_file_assets",alice.accountId)).toBe(2);
});

test("late role-slot conflict atomically rolls back blobs assets and reservation ledger",async()=>{
  const who=await user(),invoice=await entity(who,"invoices");
  const binding={mode:"existing",entityId:invoice};
  const body=batch(file({binding}),file({binding,sha256:"cd".repeat(32)}));
  await expect(reserve(who,body)).rejects.toMatchObject({status:409});
  for(const table of ["cloud_file_blobs","cloud_file_assets","cloud_file_reservations"])expect(await count(table,who.accountId)).toBe(0);
  const valid=batch(body.files[0]);await reserve(who,valid);
  await expect(reserve(who,batch({...body.files[0],size:101}))).rejects.toMatchObject({status:409});
  expect(await count("cloud_file_blobs",who.accountId)).toBe(1);
});

test("role metadata enforces exact decimal byte limits and supported MIME types",async()=>{
  const who=await user();
  await reserve(who,batch(file({size:10000000}),file({role:"profile_signature",mimeType:"image/png",size:2000000})));
  for(const patch of [
    {size:10000001},{size:0},{size:1.5},{mimeType:"image/png"},
    {role:"profile_logo",mimeType:"image/jpeg",size:2000001},
    {role:"profile_signature",mimeType:"image/jpeg"},{role:"unknown"},{sha256:"not-a-hash"},
    {binding:{mode:"staging",entityId:uuid()}},
  ])await expect(reserve(who,batch(file(patch)))).rejects.toMatchObject({status:400});
  const body=batch(file());await expect(reserve(who,{...body,accountId:uuid()})).rejects.toMatchObject({status:400});
  await expect(reserve(who,{operationId:uuid(),files:[body.files[0],body.files[0]]})).rejects.toMatchObject({status:400});
});

test("availability requires verified bytes and normal deletion retains seven days",async()=>{
  const who=await user(),invoice=await entity(who,"invoices"),asset=file({binding:{mode:"existing",entityId:invoice}});
  await reserve(who,batch(asset));
  expect(await repository.findAvailable(who.accountId,asset.fileId)).toBeNull();
  await expect(env.DB.prepare("UPDATE cloud_file_assets SET status='available' WHERE account_id=? AND id=?").bind(who.accountId,asset.fileId).run()).rejects.toThrow();
  await expect(env.DB.prepare("UPDATE cloud_file_assets SET status='deleted',deleted_at=100,purge_after=101 WHERE account_id=? AND id=?").bind(who.accountId,asset.fileId).run()).rejects.toThrow();
  await env.DB.prepare("UPDATE cloud_file_assets SET status='deleted',deleted_at=100,purge_after=? WHERE account_id=? AND id=?").bind(100+NORMAL_FILE_RETENTION_MS,who.accountId,asset.fileId).run();
  const row=await env.DB.prepare("SELECT deleted_at,purge_after FROM cloud_file_assets WHERE account_id=? AND id=?").bind(who.accountId,asset.fileId).first();
  expect(row.purge_after-row.deleted_at).toBe(604800000);
  expect(await repository.findAvailable(who.accountId,asset.fileId)).toBeNull();
});

test("inactive accounts cannot create or replay reservations",async()=>{
  const who=await user(),body=batch(file());await reserve(who,body);
  await env.DB.prepare("UPDATE cloud_accounts SET is_active=0 WHERE id=?").bind(who.accountId).run();
  await expect(reserve(who,body)).rejects.toMatchObject({status:403});
  await expect(reserve(who,batch(file()))).rejects.toMatchObject({status:403});
});

test("native inserts cannot publish and blob identity cannot change behind file references",async()=>{
  const who=await user(),invoice=await entity(who,"invoices"),otherInvoice=await entity(who,"invoices");
  const metadata=file({binding:{mode:"existing",entityId:invoice}});
  const receipt=await reserve(who,batch(metadata)),blobId=receipt.files[0].blobId;
  // A fresh valid role slot and owned entity prevent an unrelated uniqueness
  // or foreign-key error from hiding the publication bypass under test.
  await expect(env.DB.prepare("INSERT INTO cloud_file_assets(account_id,id,blob_id,role,entity_type,entity_id,binding_state,mime_type,sha256,size,status,generation_id) VALUES(?,?,?,'invoice_pdf','invoices',?,'bound','application/pdf',?,?,'available',?)")
    .bind(who.accountId,uuid(),blobId,otherInvoice,metadata.sha256,metadata.size,blobId).run()).rejects.toThrow(/cloud_file_initial_status/);
  for(const [field,value] of [["account_id",uuid()],["id",uuid()],["sha256","cd".repeat(32)],["size",101],["object_key",uuid()]]){
    await expect(env.DB.prepare(`UPDATE cloud_file_blobs SET ${field}=? WHERE account_id=? AND id=?`)
      .bind(value,who.accountId,blobId).run()).rejects.toThrow(/cloud_blob_metadata_immutable/);
  }
  await env.DB.prepare("UPDATE cloud_file_generations SET status='uploading',updated_at=unixepoch()*1000 WHERE account_id=? AND id=?").bind(who.accountId,blobId).run();
  expect((await env.DB.prepare("SELECT status FROM cloud_file_generations WHERE account_id=? AND id=?").bind(who.accountId,blobId).first()).status).toBe("uploading");
});
