#!/usr/bin/env node
// Real local Worker/R2 → Python receive_file → stopped-Worker offline cache smoke.
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";

const source=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const repository=resolve(source,"../..");
const python=process.env.TTC_SMOKE_PYTHON||join(repository,".venv",process.platform==="win32"?"Scripts/python.exe":"bin/python");
const pythonHelper=join(source,"scripts/local-download-check.py");
const {entitySchemas}=await import("../src/domain/entity-schema.js");
const project=mkdtempSync(join(tmpdir(),"ttc-local-download-smoke-"));
const children=new Set();
const started=Date.now();
let stage="initialize",server;
const check=(condition,message)=>{if(!condition)throw new Error(message);};
const sleep=milliseconds=>new Promise(resolve=>setTimeout(resolve,milliseconds));
const shutdown=new AbortController();
const deadline=AbortSignal.any([AbortSignal.timeout(120000),shutdown.signal]);
process.once("SIGTERM",()=>shutdown.abort());
process.once("SIGINT",()=>shutdown.abort());

function kill(child,signal="SIGTERM") {
  if(!child?.pid)return;
  try{
    if(process.platform==="win32")spawnSync("taskkill",["/pid",String(child.pid),"/t","/f"],{stdio:"ignore",windowsHide:true,timeout:5000});
    else process.kill(-child.pid,signal);
  }catch{/* Already exited. */}
}
async function run(args,environment,timeout=30000,executable=process.execPath,input=null) {
  check(!deadline.aborted,"deadline");
  const child=spawn(executable,args,{cwd:project,env:environment,stdio:[input===null?"ignore":"pipe","pipe","pipe"],detached:process.platform!=="win32",windowsHide:true});
  children.add(child);
  if(input!==null){
    child.stdin.on("error",()=>kill(child,"SIGKILL"));
    child.stdin.end(JSON.stringify(input));
  }
  let output="",bytes=0;
  const collect=chunk=>{bytes+=chunk.length;if(bytes>1024*1024)kill(child);};
  child.stdout.on("data",chunk=>{collect(chunk);output+=chunk.toString();});
  child.stderr.on("data",collect); // Never print child logs or operator codes.
  const timer=setTimeout(()=>kill(child,"SIGKILL"),timeout);
  const abort=()=>kill(child,"SIGKILL");deadline.addEventListener("abort",abort,{once:true});
  try{
    const [code]=await once(child,"exit");
    check(code===0&&bytes<=1024*1024,"local-command");
    return output;
  }finally{
    clearTimeout(timer);deadline.removeEventListener("abort",abort);children.delete(child);
  }
}
async function availablePort() {
  const listener=createServer();
  listener.listen(0,"127.0.0.1");await once(listener,"listening");
  const port=listener.address().port;
  await new Promise((resolve,reject)=>listener.close(error=>error?reject(error):resolve()));
  return port;
}

try{
  // Only repository code/configuration is copied, never source .dev.vars/state.
  for(const name of ["src","migrations"])cpSync(join(source,name),join(project,name),{recursive:true});
  mkdirSync(join(project,"scripts"));
  cpSync(join(source,"scripts/local-operator.mjs"),join(project,"scripts/local-operator.mjs"));
  cpSync(join(source,"package.json"),join(project,"package.json"));
  symlinkSync(join(source,"node_modules"),join(project,"node_modules"),process.platform==="win32"?"junction":"dir");
  const port=await availablePort(),origin=`http://localhost:${port}`;
  const config=JSON.parse(readFileSync(join(source,"wrangler.jsonc"),"utf8"));
  config.vars.BETTER_AUTH_URL=origin;
  config.d1_databases[0].database_name="ttc-local-download-smoke";
  writeFileSync(join(project,"wrangler.jsonc"),JSON.stringify(config),{mode:0o600});
  writeFileSync(join(project,".dev.vars"),["BETTER_AUTH_SECRET","REGISTRATION_HMAC_SECRET"].map(name=>`${name}=${randomBytes(32).toString("hex")}`).join("\n")+"\n",{mode:0o600});
  const environment={...process.env};
  // No user Cloudflare profile, credentials or injected real worker variables.
  for(const name of Object.keys(environment))if(/^(CF_|CLOUDFLARE_|WRANGLER_|BETTER_AUTH_|REGISTRATION_HMAC_|LOCAL_ADMIN_)/.test(name))delete environment[name];
  Object.assign(environment,{
    CI:"true",XDG_CONFIG_HOME:join(project,"config"),WRANGLER_LOG_PATH:join(project,"wrangler.log"),
    WRANGLER_SEND_METRICS:"false",LOCAL_ADMIN_SECRET:randomBytes(32).toString("hex"),
  });
  const wrangler=join(project,"node_modules/wrangler/bin/wrangler.js");
  const state=join(project,".wrangler/state");
  stage="local-migrations";
  await run([wrangler,"d1","migrations","apply","DB","--local","--persist-to",state,"--force"],environment);
  stage="cli-invitation";
  const email=`operator-${randomUUID()}@example.invalid`,password=`Synthetic-${randomUUID()}!`;
  const invite=JSON.parse(await run([join(project,"scripts/local-operator.mjs"),"invite",email],environment));
  check(/^[a-f0-9]{64}$/.test(invite.code),"invitation-code");

  stage="worker-start";
  server=spawn(process.execPath,[wrangler,"dev","--local","--ip","127.0.0.1","--port",String(port),"--inspector-port","0","--persist-to",state,"--log-level","error","--show-interactive-dev-session=false"],{
    cwd:project,env:environment,stdio:["ignore","pipe","pipe"],detached:process.platform!=="win32",windowsHide:true,
  });
  children.add(server);server.stdout.resume();server.stderr.resume();
  let ready=false;
  for(let attempt=0;attempt<150&&!deadline.aborted;attempt++){
    check(server.exitCode===null,"worker-exited");
    try{
      const response=await fetch(`${origin}/health`,{signal:AbortSignal.any([deadline,AbortSignal.timeout(1000)])});
      if(response.status===200){ready=true;break;}
    }catch{/* Wait only for this owned local server. */}
    await sleep(100);
  }
  check(ready,"worker-start-timeout");
  async function request(path,body,cookie) {
    const response=await fetch(`${origin}${path}`,{
      method:body===undefined?"GET":"POST",headers:{Origin:origin,"Content-Type":"application/json",...(cookie?{Cookie:cookie}:{})},
      ...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.any([deadline,AbortSignal.timeout(10000)]),
    });
    return response;
  }
  stage="http-registration";
  const registered=await request("/api/v1/registrations",{registrationId:randomUUID(),invitationCode:invite.code,name:"Synthetic operator",email,password});
  check(registered.status===200&&!registered.headers.has("set-cookie"),"registration");
  const login=await request("/api/auth/sign-in/email",{email,password});
  check(login.status===200,"login");
  const cookie=login.headers.getSetCookie().map(value=>value.split(";")[0]).join("; ");
  const meResponse=await request("/api/v1/me",undefined,cookie);
  check(meResponse.status===200,"principal");const me=await meResponse.json();
  // Populate genuine owned entities through the public sync API, no test-only
  // SQL shortcut or new ownership assertion in a file reservation.
  function payload(type,references={}) {
    const schema=entitySchemas[type],row={},refs={};
    for(const [field,definition] of Object.entries(schema.columns)){
      let value=definition.nullable?null:definition.type==="TEXT"?"":definition.type==="BLOB"?"":1;
      if(field==="year")value=2026;
      if(["logo_enabled","is_archived","is_preview"].includes(field))value=0;
      if(field==="invoice_date")value="2026-01-01";
      if(field==="invoice_number")value="SMOKE-2026-01";
      if(Object.hasOwn(schema.references,field)){
        refs[field]=references[field]??null;value=refs[field]===null?null:1;
      }
      row[field]={type:value===null?"null":definition.type==="INTEGER"?"integer":definition.type==="REAL"?"real":definition.type==="BLOB"?"blob":"text",value};
    }
    return {row,references:refs};
  }
  const organization=randomUUID(),invoice=randomUUID();
  const operation=(type,id,references={})=>({operationId:randomUUID(),entityId:id,entityType:type,operation:"upsert",baseVersion:0,revision:1,payloadSchema:1,payload:payload(type,references)});
  stage="owned-entity-sync";
  const sync=await request("/api/v1/sync/operations",{groupId:randomUUID(),operations:[operation("organizations",organization),operation("invoices",invoice,{organization_id:organization})]},cookie);
  check(sync.status===200,"owned-entity-sync");await sync.arrayBuffer();
  // Minimal genuine PDF with matching xref offsets; all content is synthetic.
  let pdf="%PDF-1.4\n";
  const offsets=[0],objects=["<< /Type /Catalog /Pages 2 0 R >>","<< /Type /Pages /Kids [3 0 R] /Count 1 >>","<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R >>","<< /Length 4 >>\nstream\nq Q\nendstream"];
  for(let i=0;i<objects.length;i++){offsets.push(Buffer.byteLength(pdf));pdf+=`${i+1} 0 obj\n${objects[i]}\nendobj\n`;}
  const xref=Buffer.byteLength(pdf);pdf+="xref\n0 5\n0000000000 65535 f \n";
  for(const offset of offsets.slice(1))pdf+=`${String(offset).padStart(10,"0")} 00000 n \n`;
  pdf+=`trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const bytes=Buffer.from(pdf),metadata={fileId:randomUUID(),role:"invoice_pdf",mimeType:"application/pdf",size:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex"),binding:{mode:"existing",entityId:invoice}};
  stage="file-reservation";
  check((await request("/api/v1/files/reservations",{operationId:randomUUID(),files:[metadata]},cookie)).status===201,"file-reservation");
  stage="verified-upload";
  const upload=await fetch(`${origin}/api/v1/files/${metadata.fileId}/content`,{method:"PUT",headers:{Origin:origin,Cookie:cookie,"Content-Type":metadata.mimeType,"X-Upload-Id":randomUUID()},body:bytes,signal:deadline});
  check(upload.status===200,"verified-upload");await upload.arrayBuffer();
  stage="python-download";
  const directory=join(project,"documents");
  const receipt=JSON.parse(await run([pythonHelper],environment,30000,python,{mode:"download",directory,origin,cookie,metadata}));
  check(receipt.downloaded&&receipt.repeatNoClobber,"python-download");
  stage="worker-stop";
  kill(server);await Promise.race([once(server,"exit").catch(()=>{}),sleep(3000)]);
  if(server.exitCode===null&&server.signalCode===null){kill(server,"SIGKILL");await Promise.race([once(server,"exit").catch(()=>{}),sleep(3000)]);}
  check(server.exitCode!==null||server.signalCode!==null,"worker-stop");children.delete(server);
  // A refused local request corroborates that offline proof cannot use Worker.
  let reachable=false;
  try{await fetch(`${origin}/health`,{signal:AbortSignal.timeout(1000)});reachable=true;}catch{/* Owned Worker stopped. */}
  check(!reachable,"worker-still-reachable");
  stage="python-offline-cache";
  const offline=JSON.parse(await run([pythonHelper],environment,15000,python,{mode:"offline",directory,metadata,receipt}));
  check(offline.offline&&offline.identityPreserved&&offline.existingInvoicePreserved,"offline-cache");
  stage="completed";
  process.stdout.write(JSON.stringify({localDownloadSmoke:"ok",localOnly:true,steps:["invited-auth","owned-entity-sync","verified-r2-upload","python-download","repeat-no-clobber","worker-stopped","offline-cache"],durationMs:Date.now()-started})+"\n");
}catch{
  process.stderr.write(`local_download_smoke_failed_at_${stage}\n`);process.exitCode=1;
}finally{
  for(const child of children)kill(child);
  if(server&&server.exitCode===null&&server.signalCode===null){
    await Promise.race([once(server,"exit").catch(()=>{}),sleep(3000)]);
    if(server.exitCode===null&&server.signalCode===null)kill(server,"SIGKILL");
  }
  rmSync(project,{recursive:true,force:true,maxRetries:5,retryDelay:200});
}
