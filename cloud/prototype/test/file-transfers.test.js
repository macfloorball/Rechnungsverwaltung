import { env, exports } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { beforeAll, expect, test } from "vitest";
import { register } from "./auth-fixture.js";
import { sha256 } from "../src/domain/protocol.js";
import { FileTransfers } from "../src/domain/file-transfers.js";
import { D1FileTransfers } from "../src/adapters/d1-file-transfers.js";
import { D1FileReservations } from "../src/adapters/d1-file-reservations.js";
import { R2ObjectStore } from "../src/adapters/r2.js";
import { validateContent } from "../src/domain/file-content.js";
import images from "./fixtures/images.json";

const origin="http://localhost:8787",uuid=()=>crypto.randomUUID();
const pdf=new TextEncoder().encode("%PDF-1.7\nSynthetic verified PDF\n%%EOF\n");
const image=name=>Uint8Array.from(atob(images[name]),c=>c.charCodeAt(0));
const send=(who,path,{method="GET",body,headers={}}={})=>exports.default.fetch(origin+path,{method,headers:{Origin:origin,...(who?{Cookie:who.cookie}:{}),...headers},body});
const json=(who,path,body)=>send(who,path,{method:"POST",body:JSON.stringify(body),headers:{"Content-Type":"application/json"}});
async function user(){
  const credentials={name:"Synthetic transfer",email:`${uuid()}@example.invalid`,password:"SyntheticTransfer92!"};
  const response=await register((path,body)=>json(null,path,body),credentials);expect(response.status).toBe(200);await response.arrayBuffer();
  const login=await json(null,"/api/auth/sign-in/email",{email:credentials.email,password:credentials.password});expect(login.status).toBe(200);
  const cookie=login.headers.getSetCookie().map(value=>value.split(";")[0]).join("; ");await login.arrayBuffer();
  const who={cookie};return {...who,...await(await send(who,"/api/v1/me")).json()};
}
async function reserve(who,bytes,{role="invoice_pdf",mimeType="application/pdf",staging=false,hash}={}){
  const entityId=uuid(),fileId=uuid(),entityType=role.startsWith("profile_")?"organizations":"invoices";
  if(!staging)await env.DB.prepare("INSERT INTO cloud_entities(account_id,entity_id,entity_type,version,tombstone,finalized,payload_schema,payload_json) VALUES(?,?,?,1,0,?,1,'{}')").bind(who.accountId,entityId,entityType,entityType==="invoices"?1:0).run();
  const metadata={fileId,role,mimeType,size:bytes.length,sha256:hash??await sha256(bytes),binding:{mode:staging?"staging":"existing",entityId:staging?null:entityId}};
  const response=await json(who,"/api/v1/files/reservations",{operationId:uuid(),files:[metadata]});
  expect(response.status,await response.clone().text()).toBe(201);
  const receipt=await response.json();return {...metadata,blobId:receipt.files[0].blobId,entityId};
}
const put=(who,file,bytes,uploadId=uuid())=>send(who,`/api/v1/files/${file.fileId}/content`,{method:"PUT",body:bytes,headers:{"Content-Type":file.mimeType,"X-Upload-Id":uploadId}});
const key=async(who,file)=>(await env.DB.prepare("SELECT g.object_key FROM cloud_file_generations g JOIN cloud_file_assets a ON a.account_id=g.account_id AND a.blob_id=g.blob_id AND a.generation_id=g.id WHERE a.account_id=? AND a.id=?").bind(who.accountId,file.fileId).first()).object_key;
beforeAll(async()=>{await applyD1Migrations(env.DB,env.TEST_MIGRATIONS);});

test("verified private transfer is idempotent and only owned bound files download",async()=>{
  const alice=await user(),bob=await user(),file=await reserve(alice,pdf),uploadId=uuid();
  expect((await send(alice,`/api/v1/files/${file.fileId}`)).status).toBe(404);
  const first=await put(alice,file,pdf,uploadId);expect(first.status,await first.clone().text()).toBe(200);const receipt=await first.json();
  expect(receipt.status).toBe("available");expect(await(await put(alice,file,pdf,uploadId)).json()).toEqual(receipt);
  const download=await send(alice,`/api/v1/files/${file.fileId}`);expect(download.status).toBe(200);expect(new Uint8Array(await download.arrayBuffer())).toEqual(pdf);
  expect((await send(bob,`/api/v1/files/${file.fileId}`)).status).toBe(404);
  expect((await put(bob,file,pdf)).status).toBe(404);
  expect((await json(alice,"/api/v1/files",{})).status).toBe(404);
  const staging=await reserve(alice,pdf,{staging:true});expect((await put(alice,staging,pdf)).status).toBe(200);
  expect((await send(alice,`/api/v1/files/${staging.fileId}`)).status).toBe(404);
});

test("wrong hash size or actual type never publishes or corrupts a shared verified blob",async()=>{
  const who=await user(),a=await reserve(who,pdf);expect((await put(who,a,pdf)).status).toBe(200);
  const b=await reserve(who,pdf),bad=pdf.slice();bad[10]^=1;
  expect((await put(who,b,bad)).status).toBe(400);
  expect((await put(who,b,pdf.subarray(1))).status).toBe(400);
  expect((await put(who,b,new Uint8Array(pdf.length+1))).status).toBe(413);
  expect(new Uint8Array(await(await send(who,`/api/v1/files/${a.fileId}`)).arrayBuffer())).toEqual(pdf);
  const fake=new TextEncoder().encode("This is not a PDF, even with its own matching hash.");
  const fakeFile=await reserve(who,fake);expect((await put(who,fakeFile,fake)).status).toBe(422);
  expect((await send(who,`/api/v1/files/${fakeFile.fileId}`)).status).toBe(404);
});

test("an existing canonical object is hashed and never blindly trusted or overwritten",async()=>{
  const who=await user(),file=await reserve(who,pdf),objectKey=await key(who,file);
  const corrupted=pdf.slice();corrupted[10]^=1;await env.FILES.put(objectKey,corrupted);
  expect((await put(who,file,pdf)).status).toBe(409);
  expect(new Uint8Array(await(await env.FILES.get(objectKey)).arrayBuffer())).toEqual(corrupted);
  expect((await send(who,`/api/v1/files/${file.fileId}`)).status).toBe(404);
});

test("leases exclude parallel writers and stale commits do not publish",async()=>{
  const who=await user(),file=await reserve(who,pdf),repo=new D1FileTransfers(env.DB),metadata=await repo.metadata(who.accountId,file.fileId);
  const attempts=await Promise.allSettled([repo.begin(who.accountId,metadata,uuid()),repo.begin(who.accountId,metadata,uuid())]);
  expect(attempts.filter(value=>value.status==="fulfilled")).toHaveLength(1);
  const old=attempts.find(value=>value.status==="fulfilled").value;
  await env.DB.prepare("UPDATE cloud_file_uploads SET lease_until=0 WHERE account_id=? AND id=?").bind(who.accountId,old.id).run();
  await expect(repo.finish(who.accountId,old)).rejects.toMatchObject({status:409});
  expect((await put(who,file,pdf)).status).toBe(200);
  await expect(repo.finish(who.accountId,old)).rejects.toMatchObject({status:409});
  expect((await send(who,`/api/v1/files/${file.fileId}`)).status).toBe(200);
});

test("late lease loss after canonical handling cleans only the private attempt key",async()=>{
  const who=await user(),a=await reserve(who,pdf);expect((await put(who,a,pdf)).status).toBe(200);
  const b=await reserve(who,pdf),repo=new D1FileTransfers(env.DB),objects=new R2ObjectStore(env.FILES),deleted=[];
  const wrapped={put:(...args)=>objects.put(...args),get:(...args)=>objects.get(...args),delete:async k=>{deleted.push(k);return objects.delete(k);},
    createIfAbsent:async(...args)=>{const result=await objects.createIfAbsent(...args);await env.DB.prepare("UPDATE cloud_file_uploads SET lease_until=0 WHERE account_id=? AND status='active'").bind(who.accountId).run();return result;}};
  const service=new FileTransfers({transfers:repo,reservations:new D1FileReservations(env.DB),objects:wrapped});
  await expect(service.upload({accountId:who.accountId},b.fileId,uuid(),new Request(origin,{method:"PUT",headers:{"Content-Type":"application/pdf"},body:pdf}))).rejects.toMatchObject({status:409});
  expect(deleted).toHaveLength(1);expect(deleted[0]).toMatch(/^_tmp\//);expect(deleted).not.toContain(await key(who,a));
  expect(new Uint8Array(await(await send(who,`/api/v1/files/${a.fileId}`)).arrayBuffer())).toEqual(pdf);
  expect((await send(who,`/api/v1/files/${b.fileId}`)).status).toBe(404);
});

test("PNG JPEG and Adam7 bytes are checked and malformed structures are refused",async()=>{
  const who=await user();
  for(const [name,mimeType]of [["logo","image/jpeg"],["adam7","image/png"]]){
    const bytes=image(name),file=await reserve(who,bytes,{role:"profile_logo",mimeType});
    expect((await put(who,file,bytes)).status).toBe(200);
  }
  const malformed=Uint8Array.from([255,216,255,192,0,8,8,0,1,0,1,3,255,218,0,2,255,217]);
  await expect(validateContent(malformed,"image/jpeg")).rejects.toMatchObject({status:422});
  const png=image("adam7");png[40]^=1;await expect(validateContent(png,"image/png")).rejects.toMatchObject({status:422});
  await expect(validateContent(image("overwide"),"image/png")).rejects.toMatchObject({status:422});
});

test("PNG profile signature uploads authenticated and downloads byte-identically",async()=>{
  const who=await user(),bytes=image("adam7");
  const file=await reserve(who,bytes,{role:"profile_signature",mimeType:"image/png"});
  const uploaded=await put(who,file,bytes);expect(uploaded.status).toBe(200);await uploaded.arrayBuffer();
  const downloaded=await send(who,`/api/v1/files/${file.fileId}`);
  expect(downloaded.status).toBe(200);expect(downloaded.headers.get("Content-Type")).toBe("image/png");
  expect(new Uint8Array(await downloaded.arrayBuffer())).toEqual(bytes);
});

test("maximum RGBA16 PNG validates through bounded inflate without a full raster buffer",async()=>{
  await expect(validateContent(image("rgba16-max"),"image/png")).resolves.toBeUndefined();
});

test("unknown-length stream overrun cancels its reader and never creates a canonical object",async()=>{
  const who=await user(),file=await reserve(who,pdf),uploadId=uuid();let cancelled=false;
  const body=new ReadableStream({start(controller){controller.enqueue(pdf.subarray(0,5));controller.enqueue(new Uint8Array(pdf.length));},cancel(){cancelled=true;}});
  const request=new Request(origin,{method:"PUT",headers:{"Content-Type":"application/pdf"},body});
  expect(request.headers.has("Content-Length")).toBe(false);
  const service=new FileTransfers({transfers:new D1FileTransfers(env.DB),reservations:new D1FileReservations(env.DB),objects:new R2ObjectStore(env.FILES)});
  await expect(service.upload({accountId:who.accountId},file.fileId,uploadId,request)).rejects.toMatchObject({status:413});
  expect(cancelled).toBe(true);expect(await env.FILES.get(await key(who,file))).toBeNull();
  expect((await env.DB.prepare("SELECT status FROM cloud_file_uploads WHERE account_id=? AND id=?").bind(who.accountId,uploadId).first()).status).toBe("failed");
  expect((await send(who,`/api/v1/files/${file.fileId}`)).status).toBe(404);
});

test("a transport stream error fails the lease and a complete retry safely restarts",async()=>{
  const who=await user(),file=await reserve(who,pdf),uploadId=uuid();let pulls=0;
  const body=new ReadableStream({pull(controller){if(pulls++===0)controller.enqueue(pdf.subarray(0,5));else controller.error(new Error("synthetic transport abort"));}});
  const service=new FileTransfers({transfers:new D1FileTransfers(env.DB),reservations:new D1FileReservations(env.DB),objects:new R2ObjectStore(env.FILES)});
  await expect(service.upload({accountId:who.accountId},file.fileId,uploadId,new Request(origin,{method:"PUT",headers:{"Content-Type":"application/pdf"},body}))).rejects.toThrow("synthetic transport abort");
  expect(await env.FILES.get(await key(who,file))).toBeNull();
  expect((await env.DB.prepare("SELECT status FROM cloud_file_uploads WHERE account_id=? AND id=?").bind(who.accountId,uploadId).first()).status).toBe("failed");
  expect((await put(who,file,pdf,uploadId)).status).toBe(200);
  expect(new Uint8Array(await(await send(who,`/api/v1/files/${file.fileId}`)).arrayBuffer())).toEqual(pdf);
});

test("the exact 10,000,000-byte PDF boundary transfers and verifies successfully",async()=>{
  const who=await user(),bytes=new Uint8Array(10000000);bytes.fill(32);
  bytes.set(new TextEncoder().encode("%PDF-1.7\nSynthetic boundary test\n"));
  bytes.set(new TextEncoder().encode("%%EOF\n"),bytes.length-6);
  const file=await reserve(who,bytes);
  expect((await put(who,file,bytes)).status).toBe(200);
  const downloaded=await send(who,`/api/v1/files/${file.fileId}`);expect(downloaded.status).toBe(200);
  expect(await sha256(new Uint8Array(await downloaded.arrayBuffer()))).toBe(file.sha256);
});

test.each(["failed","completed"])("upload IDs remain bound to the original file and blob after %s",async state=>{
  const who=await user(),a=await reserve(who,pdf),uploadId=uuid();
  const initial=pdf.slice();if(state==="failed")initial[10]^=1;
  expect((await put(who,a,initial,uploadId)).status).toBe(state==="failed"?400:200);
  const bytesB=pdf.slice();bytesB[12]^=1;
  const b=await reserve(who,bytesB);
  expect(b.blobId).not.toBe(a.blobId);
  const before=await env.DB.prepare("SELECT file_id,blob_id,lease_token,temp_key,status FROM cloud_file_uploads WHERE account_id=? AND id=?").bind(who.accountId,uploadId).first();
  expect((await put(who,b,bytesB,uploadId)).status).toBe(409);
  expect(await env.DB.prepare("SELECT file_id,blob_id,lease_token,temp_key,status FROM cloud_file_uploads WHERE account_id=? AND id=?").bind(who.accountId,uploadId).first()).toEqual(before);
  expect(await env.FILES.get(await key(who,b))).toBeNull();
  expect((await env.DB.prepare("SELECT g.status FROM cloud_file_generations g JOIN cloud_file_assets a ON a.account_id=g.account_id AND a.blob_id=g.blob_id AND a.generation_id=g.id WHERE a.account_id=? AND a.id=?").bind(who.accountId,b.fileId).first()).status).toBe("reserved");
  expect((await send(who,`/api/v1/files/${b.fileId}`)).status).toBe(404);
  if(state==="completed")expect(new Uint8Array(await(await send(who,`/api/v1/files/${a.fileId}`)).arrayBuffer())).toEqual(pdf);
});
