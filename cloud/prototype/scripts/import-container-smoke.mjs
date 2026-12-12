#!/usr/bin/env node
// Real SQLite snapshot compiler → encoder → isolated Worker validation smoke.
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
const pythonHelper=join(source,"scripts/import-container-check.py");
const project=mkdtempSync(join(tmpdir(),"ttc-import-container-smoke-"));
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
  config.d1_databases[0].database_name="ttc-import-container-smoke";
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
  stage="python-encoder";
  const encoded=JSON.parse(await run([pythonHelper],environment,30000,python,{directory:project}));
  check(encoded.snapshotCompiled&&encoded.planRestartVerified&&encoded.repeatable&&encoded.sourcePreserved&&encoded.packetCount>1&&encoded.entityCount>0,"python-encoder");
  stage="inventoried-asset-staging";
  check(encoded.assetInventory&&Array.isArray(encoded.assets)&&encoded.assets.length===5,"asset-inventory");
  check(new Set(encoded.assets.map(asset=>asset.role)).size===5,"five-file-roles");
  for(const asset of encoded.assets){
    check(/^cloud-[0-9a-f-]+\.(pdf|png|jpg)$/.test(asset.name),"derived-asset-name");
    const bytes=readFileSync(join(project,"asset-outputs",asset.name));
    check(bytes.length===asset.size&&createHash("sha256").update(bytes).digest("hex")===asset.sha256,"asset-bytes");
    const operationId=randomUUID(),uploadId=randomUUID();
    const reservation=await request("/api/v1/files/reservations",{operationId,files:[{
      fileId:asset.fileId,role:asset.role,mimeType:asset.mimeType,size:asset.size,sha256:asset.sha256,
      binding:{mode:"staging",entityId:null},
    }]},cookie);
    check(reservation.status===201,"asset-reservation");const reserved=await reservation.json();
    check(reserved.operationId===operationId&&reserved.files?.[0]?.fileId===asset.fileId,"asset-reservation-receipt");
    for(let retry=0;retry<2;retry++){
      const upload=await fetch(`${origin}/api/v1/files/${asset.fileId}/content`,{method:"PUT",headers:{
        Origin:origin,Cookie:cookie,"Content-Type":asset.mimeType,"X-Upload-Id":uploadId,
      },body:bytes,signal:deadline});
      check(upload.status===200,"asset-upload");const uploaded=await upload.json();
      check(uploaded.fileId===asset.fileId&&uploaded.uploadId===uploadId&&uploaded.sha256===asset.sha256&&uploaded.size===asset.size&&uploaded.status==="reserved","asset-upload-receipt");
    }
    const inaccessible=await request(`/api/v1/files/${asset.fileId}`,undefined,cookie);
    check(inaccessible.status===404,"unbound-asset-private");await inaccessible.arrayBuffer();
  }
  const importId=randomUUID();
  stage="import-start";
  const startedImport=await request("/api/v1/imports",{importId,manifestHash:encoded.manifestHash,packetCount:encoded.packetCount},cookie);
  check(startedImport.status===201||startedImport.status===200,"import-start");await startedImport.arrayBuffer();
  stage="import-packets";
  for(let index=0;index<encoded.packetCount;index++){
    const bytes=readFileSync(join(project,"packets",`${index}.bin`));
    check(bytes.length>0&&bytes.length<=262144,"bounded-packet");
    const response=await fetch(`${origin}/api/v1/imports/${importId}/packets/${index}`,{method:"PUT",headers:{Origin:origin,Cookie:cookie,"Content-Type":"application/octet-stream","X-Packet-SHA256":createHash("sha256").update(bytes).digest("hex")},body:bytes,signal:deadline});
    check(response.status===200||response.status===201,"import-packet");await response.arrayBuffer();
  }
  stage="import-status";
  const status=await(await request(`/api/v1/imports/${importId}`,undefined,cookie)).json();
  check(status.state==="active"&&status.receivedCount===encoded.packetCount&&status.revision===encoded.packetCount,"packet-status");
  stage="container-validation";
  const validated=await request(`/api/v1/imports/${importId}/validate/v1`,{expectedRevision:status.revision},cookie);
  check(validated.status===200,"container-validation");const receipt=await validated.json();
  check(receipt.importId===importId&&receipt.codec==="ttc-import-v1"&&receipt.containerIntegrity==="valid"&&receipt.sessionRevision===status.revision&&receipt.manifestHash===encoded.manifestHash&&receipt.entryCount===encoded.entryCount&&receipt.totalBytes===encoded.totalBytes,"validation-receipt");
  const replay=await(await request(`/api/v1/imports/${importId}/validate/v1`,{expectedRevision:status.revision},cookie)).json();
  check(JSON.stringify(replay)===JSON.stringify(receipt),"validation-replay");
  stage="entity-validation";
  const entityResponse=await request(`/api/v1/imports/${importId}/validate/entities/v1`,{expectedRevision:status.revision},cookie);
  check(entityResponse.status===200,"entity-validation");const entityReceipt=await entityResponse.json();
  check(entityReceipt.entityPayloads==="valid"&&entityReceipt.entityCount===encoded.entityCount&&entityReceipt.unvalidatedFileCount===0&&entityReceipt.referenceGraph==="not_checked"&&entityReceipt.fileSemantics==="not_checked","entity-receipt");
  stage="graph-validation";
  const graphResponse=await request(`/api/v1/imports/${importId}/validate/graph/v1`,{expectedRevision:status.revision},cookie);
  check(graphResponse.status===200,"graph-validation");const graphReceipt=await graphResponse.json();
  check(graphReceipt.referenceGraph==="valid"&&graphReceipt.localKeys==="valid"&&graphReceipt.entityCount===encoded.entityCount&&graphReceipt.businessUniqueness==="not_checked"&&graphReceipt.fileSemantics==="not_checked","graph-receipt");
  const graphReplay=await(await request(`/api/v1/imports/${importId}/validate/graph/v1`,{expectedRevision:status.revision},cookie)).json();
  check(JSON.stringify(graphReplay)===JSON.stringify(graphReceipt),"graph-replay");
  stage="no-publication";
  const checkData=JSON.parse(await run([wrangler,"d1","execute","DB","--local","--persist-to",state,"--command","SELECT (SELECT count(*) FROM cloud_entities) AS entities,(SELECT count(*) FROM cloud_groups) AS groups,(SELECT count(*) FROM cloud_file_bindings) AS bindings;","--json"],environment));
  check(checkData.some(item=>item.results?.some(row=>row.entities===0&&row.groups===0&&row.bindings===0)),"no-business-publication");
  const after=await(await request(`/api/v1/imports/${importId}`,undefined,cookie)).json();
  check(after.state==="active"&&after.revision===status.revision,"not-ready");
  stage="completed";
  process.stdout.write(JSON.stringify({importContainerSmoke:"ok",localOnly:true,steps:["invited-auth","sqlite-snapshot-compiler","durable-plan","verified-plan-reload","python-encoder","large-utf8-null-entry","repeatable-packets","source-preserved","five-role-inventory","private-staged-assets","asset-upload-retry","raw-packet-upload","v1-validation","entity-validation","graph-validation","validation-replay","no-business-publication"],packetCount:encoded.packetCount,durationMs:Date.now()-started})+"\n");
}catch{
  process.stderr.write(`import_container_smoke_failed_at_${stage}\n`);process.exitCode=1;
}finally{
  for(const child of children)kill(child);
  if(server&&server.exitCode===null&&server.signalCode===null){
    await Promise.race([once(server,"exit").catch(()=>{}),sleep(3000)]);
    if(server.exitCode===null&&server.signalCode===null)kill(server,"SIGKILL");
  }
  rmSync(project,{recursive:true,force:true,maxRetries:5,retryDelay:200});
}
