#!/usr/bin/env node
// Local operator access is OS filesystem authority, never an HTTP bootstrap.
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

function main(){
const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const args=process.argv.slice(2),command=args[0];
const usage="Local only: node scripts/local-operator.mjs invite [target-email] | grant-admin <domain-account-uuid> | reset <email>";
if(command==="--help"){process.stdout.write(usage+"\n");process.exit(0);}
const fail=()=>{throw new Error("local_operator_rejected");};
if(!["invite","grant-admin","reset"].includes(command)||args.length>2||args.some(value=>value.startsWith("--")))fail();
// Intent guard only: it is not compared with an attacker-selected second value
// and is not an authorization credential accepted by the HTTP service.
if(!process.env.LOCAL_ADMIN_SECRET||process.env.LOCAL_ADMIN_SECRET.length<32)fail();
const quote=value=>"'"+value.replaceAll("'","''")+"'";
const email=value=>{
  if(typeof value!=="string")fail();
  value=value.trim().toLowerCase();
  if(value.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))fail();
  return value;
};
const code=randomBytes(32).toString("hex"),hash=createHash("sha256").update(code).digest("hex"),id=randomUUID();
let sql,output;
if(command==="invite"){
  const target=args[1]?email(args[1]):null,expiresAt=Date.now()+3600000;
  sql=`INSERT INTO cloud_invitations(id,code_hash,target_email,expires_at) VALUES(${quote(id)},${quote(hash)},${target?quote(target):"NULL"},${expiresAt}) RETURNING id;`;
  output={id,code,targetEmail:target,expiresAt};
}else if(command==="grant-admin"){
  if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(args[1]??""))fail();
  sql=`UPDATE cloud_accounts SET is_admin=1 WHERE id=${quote(args[1])} AND is_active=1 RETURNING id;`;
  output={accountId:args[1],admin:true};
}else{
  const target=email(args[1]),expiresAt=Date.now()+900000;
  sql=`INSERT INTO cloud_password_reset_tokens(id,token_hash,user_id,expires_at) SELECT ${quote(id)},${quote(hash)},id,${expiresAt} FROM "user" WHERE email=${quote(target)} RETURNING id;`;
  output={id,code,expiresAt};
}
const temporary=mkdtempSync(join(tmpdir(),"ttc-local-operator-"));
try{
  const file=join(temporary,"operation.sql");writeFileSync(file,sql,{mode:0o600});
  const result=spawnSync(process.execPath,[join(root,"node_modules/wrangler/bin/wrangler.js"),"d1","execute","DB","--local","--file",file,"--json"],{
    cwd:root,encoding:"utf8",env:{...process.env,WRANGLER_SEND_METRICS:"false"},timeout:30000,
  });
  if(result.status!==0)fail();
  const data=JSON.parse(result.stdout);
  if(!Array.isArray(data)||!data.some(item=>item.results?.some(row=>row.id)))fail();
  // The only deliberate plaintext code display, once to the local operator.
  process.stdout.write(JSON.stringify(output)+"\n");
}catch{fail();}finally{rmSync(temporary,{recursive:true,force:true});}

}
try{main();}catch{process.stderr.write("Local operator request rejected. Use --help for local-only commands.\n");process.exitCode=1;}
