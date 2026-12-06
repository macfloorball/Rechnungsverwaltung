import {env,exports} from "cloudflare:workers";
import {applyD1Migrations} from "cloudflare:test";
import {beforeAll,expect,test} from "vitest";
import {register} from "./auth-fixture.js";
import {sha256} from "../src/domain/protocol.js";
import {D1FileTransfers} from "../src/adapters/d1-file-transfers.js";
import {D1FileReservations} from "../src/adapters/d1-file-reservations.js";
import {R2ObjectStore} from "../src/adapters/r2.js";
import {FileTransfers} from "../src/domain/file-transfers.js";
const origin="http://localhost:8787",uuid=()=>crypto.randomUUID();
const pdf=new TextEncoder().encode("%PDF-1.7\nSynthetic recovery\n%%EOF\n");
const send=(path,body,cookie)=>exports.default.fetch(origin+path,{method:body===undefined?"GET":"POST",headers:{Origin:origin,"Content-Type":"application/json",...(cookie?{Cookie:cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
async function setup(){
 const email=`${uuid()}@example.invalid`,password="SyntheticRecovery92!";
 const reg=await register((path,body)=>send(path,body),{name:"Recovery",email,password});expect(reg.status).toBe(200);await reg.arrayBuffer();
 const login=await send("/api/auth/sign-in/email",{email,password});expect(login.status).toBe(200);
 const cookie=login.headers.getSetCookie().map(v=>v.split(";")[0]).join("; ");await login.arrayBuffer();
 const who=await(await send("/api/v1/me",undefined,cookie)).json();who.cookie=cookie;
 const entityId=uuid(),fileId=uuid();
 await env.DB.prepare("INSERT INTO cloud_entities(account_id,entity_id,entity_type,version,tombstone,finalized,payload_schema,payload_json) VALUES(?,?,'invoices',1,0,1,1,'{}')").bind(who.accountId,entityId).run();
 const reserved=await send("/api/v1/files/reservations",{operationId:uuid(),files:[{fileId,role:"invoice_pdf",mimeType:"application/pdf",size:pdf.length,sha256:await sha256(pdf),binding:{mode:"existing",entityId}}]},cookie);expect(reserved.status).toBe(201);await reserved.arrayBuffer();
 const repo=new D1FileTransfers(env.DB),objects=new R2ObjectStore(env.FILES),reservations=new D1FileReservations(env.DB);
 return{who,fileId,repo,objects,reservations,service:new FileTransfers({transfers:repo,objects,reservations}),file:await repo.metadata(who.accountId,fileId)};
}
const req=()=>new Request(origin,{method:"PUT",headers:{"Content-Type":"application/pdf"},body:pdf});
beforeAll(async()=>{await applyD1Migrations(env.DB,env.TEST_MIGRATIONS);});

test("retry retains old temp history and cleanup rechecks confirmed keys after a lost writer",async()=>{
 const {who,fileId,repo,objects,service,file}=await setup(),id=uuid();
 const first=await repo.begin(who.accountId,file,id);await objects.put(first.temp_key,pdf,"application/pdf",file.sha256);await repo.fail(who.accountId,first);
 const second=await repo.begin(who.accountId,file,id);expect(second.temp_key).not.toBe(first.temp_key);await repo.fail(who.accountId,second);
 expect((await repo.attemptHistory(who.accountId,fileId,id)).length).toBe(2);
 expect((await service.cleanup(who,fileId,id)).batchConfirmed).toBe(true);expect(await objects.head(first.temp_key)).toBeNull();
 // A crashed writer has no finally: late creation after ACK must remain findable.
 await objects.put(first.temp_key,pdf,"application/pdf",file.sha256);
 expect((await service.cleanup(who,fileId,id)).batchConfirmed).toBe(true);expect(await objects.head(first.temp_key)).toBeNull();
 expect((await repo.attemptHistory(who.accountId,fileId,id)).length).toBe(2);
 await expect(env.DB.prepare("UPDATE cloud_file_uploads SET temp_key=? WHERE account_id=? AND id=?").bind(`_tmp/${who.accountId}/${uuid()}`,who.accountId,id).run()).rejects.toThrow();
});

test("cleanup before a blocked PUT completes is rearmed and only its own temp is deleted",async()=>{
 const {who,fileId,repo,objects,reservations,file}=await setup();let release,started;
 const gate=new Promise(resolve=>{release=resolve;}),ready=new Promise(resolve=>{started=resolve;});
 const wrapped=Object.create(objects);wrapped.put=async(...args)=>{started();await gate;return objects.put(...args);};
 const service=new FileTransfers({transfers:repo,objects:wrapped,reservations}),id=uuid();
 const result=service.upload(who,fileId,id,req()).then(value=>({value}),error=>({error}));await ready;
 const attempt=await env.DB.prepare("SELECT * FROM cloud_file_uploads WHERE account_id=? AND id=?").bind(who.accountId,id).first();
 try{
  await env.DB.prepare("UPDATE cloud_file_uploads SET lease_until=0 WHERE account_id=? AND id=?").bind(who.accountId,id).run();
  expect((await service.cleanup(who,fileId,id)).batchConfirmed).toBe(true);
 }finally{release();}
 expect((await result).error.status).toBe(409);
 expect(await objects.head(attempt.temp_key)).toBeNull();expect(await objects.head(file.object_key)).toBeNull();
 const history=(await repo.attemptHistory(who.accountId,fileId,id))[0];expect(history.cleanup_state).toBe("confirmed");expect(history.cleanup_generation).toBeGreaterThan(1);
});

test("lost cleanup ACK and stale claims are repeatable without touching canonical data",async()=>{
 const {who,fileId,repo,objects,reservations,file}=await setup(),id=uuid(),attempt=await repo.begin(who.accountId,file,id);
 await repo.fail(who.accountId,attempt);await objects.put(attempt.temp_key,pdf,"application/pdf",file.sha256);await objects.createIfAbsent(file.object_key,pdf,"application/pdf",file.sha256);
 const wrapped=Object.create(repo);wrapped.confirmCleanup=async(...args)=>{await repo.confirmCleanup(...args);throw new Error("synthetic lost ACK");};
 await expect(new FileTransfers({transfers:wrapped,objects,reservations}).cleanup(who,fileId,id)).rejects.toThrow("synthetic lost ACK");
 const service=new FileTransfers({transfers:repo,objects,reservations});expect((await service.cleanup(who,fileId,id)).batchConfirmed).toBe(true);
 const row=(await repo.attemptHistory(who.accountId,fileId,id))[0],claim=await repo.claimCleanup(who.accountId,row);
 await repo.armCleanup(who.accountId,attempt);expect(await repo.confirmCleanup(who.accountId,claim)).toBe(false);
 expect((await service.cleanup(who,fileId,id)).batchConfirmed).toBe(true);
 expect(new Uint8Array(await(await objects.get(file.object_key)).arrayBuffer())).toEqual(pdf);
});

test("an actual R2 delete with a lost response remains safely retryable",async()=>{
 const {who,fileId,repo,objects,reservations,file}=await setup(),id=uuid(),attempt=await repo.begin(who.accountId,file,id);
 await repo.fail(who.accountId,attempt);await objects.put(attempt.temp_key,pdf,"application/pdf",file.sha256);
 await objects.createIfAbsent(file.object_key,pdf,"application/pdf",file.sha256);
 const wrapped=Object.create(objects);let deleted=false;
 wrapped.delete=async key=>{await objects.delete(key);deleted=true;throw new Error("synthetic lost R2 delete response");};
 await expect(new FileTransfers({transfers:repo,objects:wrapped,reservations}).cleanup(who,fileId,id)).rejects.toThrow("synthetic lost R2 delete response");
 expect(deleted).toBe(true);expect(await objects.head(attempt.temp_key)).toBeNull();
 expect((await repo.attemptHistory(who.accountId,fileId,id))[0].cleanup_state).toBe("pending");
 const retried=await new FileTransfers({transfers:repo,objects,reservations}).cleanup(who,fileId,id);
 expect(retried.batchConfirmed).toBe(true);expect(retried.confirmed).toBe(1);
 expect((await repo.attemptHistory(who.accountId,fileId,id))[0].cleanup_state).toBe("confirmed");
 expect(new Uint8Array(await(await objects.get(file.object_key)).arrayBuffer())).toEqual(pdf);
});

test("verified canonical data can recover a failed DB publication without client bytes",async()=>{
 const {who,fileId,repo,objects,reservations,file}=await setup(),id=uuid();
 const fault=Object.create(repo);fault.finish=async()=>{throw new Error("synthetic precommit crash");};
 await expect(new FileTransfers({transfers:fault,objects,reservations}).upload(who,fileId,id,req())).rejects.toThrow("synthetic precommit crash");
 expect(await objects.head(file.object_key)).not.toBeNull();
 const recovered=await send(`/api/v1/files/${fileId}/recover`,{uploadId:id},who.cookie);expect(recovered.status).toBe(200);const receipt=await recovered.json();expect(receipt.status).toBe("available");
 expect(await(await send(`/api/v1/files/${fileId}/recover`,{uploadId:id},who.cookie)).json()).toEqual(receipt);
 const download=await exports.default.fetch(origin+`/api/v1/files/${fileId}`,{headers:{Cookie:who.cookie}});expect(download.status).toBe(200);expect(new Uint8Array(await download.arrayBuffer())).toEqual(pdf);
 const missing=await setup();expect((await send(`/api/v1/files/${missing.fileId}/recover`,{uploadId:uuid()},missing.who.cookie)).status).toBe(409);
 expect((await send(`/api/v1/files/${fileId}/cleanup`,{uploadId:id},missing.who.cookie)).status).toBe(404);
 expect((await send(`/api/v1/files/${fileId}/cleanup`,null,who.cookie)).status).toBe(400);
});
