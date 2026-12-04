#!/usr/bin/env node
// Real local-only CLI → HTTP → CLI role grant → HTTP admin acceptance.
import { randomBytes, randomUUID } from "node:crypto";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";

const source=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const project=mkdtempSync(join(tmpdir(),"ttc-operator-smoke-"));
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
async function run(args,environment,timeout=30000) {
  check(!deadline.aborted,"deadline");
  const child=spawn(process.execPath,args,{cwd:project,env:environment,stdio:["ignore","pipe","pipe"],detached:process.platform!=="win32",windowsHide:true});
  children.add(child);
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
  config.d1_databases[0].database_name="ttc-operator-smoke-local";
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
  const inviteBody={expiresInSeconds:600,targetEmail:null};
  stage="non-admin-denied";
  check((await request("/api/v1/admin/invitations",inviteBody,cookie)).status===403,"unprivileged-admin");

  stage="cli-admin-grant";
  const granted=JSON.parse(await run([join(project,"scripts/local-operator.mjs"),"grant-admin",me.accountId],environment));
  check(granted.admin===true&&granted.accountId===me.accountId,"admin-grant");
  stage="http-admin-session";
  const created=await request("/api/v1/admin/invitations",inviteBody,cookie);
  check(created.status===201,"admin-session");const newInvite=await created.json();
  check(/^[a-f0-9]{64}$/.test(newInvite.code),"admin-invitation");
  check((await request(`/api/v1/admin/invitations/${newInvite.id}/revoke`,{},cookie)).status===200,"admin-revoke");
  stage="completed";
  process.stdout.write(JSON.stringify({operatorSmoke:"ok",localOnly:true,steps:["cli-invitation","http-registration","non-admin-denied","cli-admin-grant","http-admin-session","admin-revoke"],durationMs:Date.now()-started})+"\n");
}catch{
  process.stderr.write(`operator_smoke_failed_at_${stage}\n`);process.exitCode=1;
}finally{
  for(const child of children)kill(child);
  if(server&&server.exitCode===null){
    await Promise.race([once(server,"exit").catch(()=>{}),sleep(3000)]);
    if(server.exitCode===null)kill(server,"SIGKILL");
  }
  rmSync(project,{recursive:true,force:true,maxRetries:5,retryDelay:200});
}
