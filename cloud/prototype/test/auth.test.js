import { env, exports } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { beforeAll, expect, test } from "vitest";
import { createAuth } from "../src/adapters/better-auth.js";
import { invitation } from "./auth-fixture.js";
import { randomCode } from "../src/adapters/invitations.js";
import { sha256 } from "../src/domain/protocol.js";

const base="http://localhost:8787", uuid=()=>crypto.randomUUID();
const send=(path,body,cookie)=>exports.default.fetch(`${base}${path}`,{
  method:body===undefined?"GET":"POST",
  headers:{Origin:base,"Content-Type":"application/json",...(cookie?{Cookie:cookie}:{})},
  ...(body===undefined?{}:{body:JSON.stringify(body)}),
});
const cookies=response=>response.headers.getSetCookie().map(value=>value.split(";")[0]).join("; ");
async function registration(options={}) {
  const invite=options.invite??await invitation();
  return {registrationId:uuid(),invitationCode:invite.code,name:"Synthetic",email:`${uuid()}@example.invalid`,password:"SyntheticPassword90!",...options.body};
}
async function login(body,password=body.password) {
  const response=await send("/api/auth/sign-in/email",{email:body.email,password});
  expect(response.status,await response.clone().text()).toBe(200);
  return cookies(response);
}
async function account() {
  const body=await registration();
  expect((await send("/api/v1/registrations",body)).status).toBe(200);
  const cookie=await login(body),me=await (await send("/api/v1/me",undefined,cookie)).json();
  return {body,cookie,...me};
}
beforeAll(async()=>{await applyD1Migrations(env.DB,env.TEST_MIGRATIONS);});

test("only invited registration creates accounts and retry never creates a session",async()=>{
  for(const path of ["/api/auth/sign-up/email","/api/auth/sign-in/social","/api/auth/reset-password","/api/auth/request-password-reset"])
    expect((await send(path,{})).status).toBe(404);
  const direct=await createAuth(env).handler(new Request(`${base}/api/auth/sign-up/email`,{
    method:"POST",headers:{Origin:base,"Content-Type":"application/json"},body:JSON.stringify({name:"No bypass",email:"bypass@example.invalid",password:"SyntheticPassword90!"}),
  }));
  expect(direct.status).toBe(400);
  expect((await send("/api/v1/registrations",{})).status).toBe(400);
  const body=await registration();
  const first=await send("/api/v1/registrations",body);
  expect(first.status,await first.clone().text()).toBe(200);
  expect(first.headers.get("set-cookie")).toBeNull();
  const receipt=await first.json();
  const replay=await send("/api/v1/registrations",body);
  expect(await replay.json()).toEqual(receipt);expect(replay.headers.get("set-cookie")).toBeNull();
  expect((await send("/api/v1/registrations",{...body,password:"DifferentPassword90!"})).status).toBe(400);
  expect((await send("/api/v1/registrations",{...body,registrationId:uuid(),email:`${uuid()}@example.invalid`})).status).toBe(400);
  const stored=await env.DB.prepare("SELECT request_fingerprint,password_hash FROM cloud_registrations WHERE registration_id=?").bind(body.registrationId).first();
  expect(stored.password_hash).toBeNull();expect(stored.request_fingerprint).toMatch(/^[a-f0-9]{64}$/);
  const invite=await env.DB.prepare("SELECT * FROM cloud_invitations WHERE consumed_by IS NOT NULL LIMIT 1").first();
  expect(JSON.stringify(invite)).not.toContain(body.invitationCode);
  expect(await login(body)).toContain("session_token=");
});

test("expired revoked and target-mismatched invitations stay unusable",async()=>{
  const expired=await invitation();await env.DB.prepare("UPDATE cloud_invitations SET expires_at=1 WHERE id=?").bind(expired.id).run();
  expect((await send("/api/v1/registrations",await registration({invite:expired}))).status).toBe(400);
  const revoked=await invitation();await env.DB.prepare("UPDATE cloud_invitations SET revoked_at=1 WHERE id=?").bind(revoked.id).run();
  expect((await send("/api/v1/registrations",await registration({invite:revoked}))).status).toBe(400);
  const target=await invitation({targetEmail:"target@example.invalid"});
  expect((await send("/api/v1/registrations",await registration({invite:target}))).status).toBe(400);
  expect((await env.DB.prepare("SELECT consumed_by FROM cloud_invitations WHERE id=?").bind(target.id).first()).consumed_by).toBeNull();
});

test("parallel invitation redemption creates exactly one account; identical retry is stable",async()=>{
  const invite=await invitation(),one=await registration({invite}),two=await registration({invite});
  const results=await Promise.all([send("/api/v1/registrations",one),send("/api/v1/registrations",two)]);
  expect(results.map(response=>response.status).sort()).toEqual([200,400]);
  const users=await env.DB.prepare('SELECT count(*) AS n FROM "user" WHERE email IN(?,?)').bind(one.email,two.email).first();expect(users.n).toBe(1);
  const retry=await registration();
  const repeated=await Promise.all([send("/api/v1/registrations",retry),send("/api/v1/registrations",retry)]);
  expect(repeated.every(response=>response.status===200)).toBe(true);
  expect(await repeated[0].json()).toEqual(await repeated[1].json());
});

test("late domain insertion failure rolls back user credential receipt and invitation",async()=>{
  const body=await registration();
  await env.DB.exec("CREATE TRIGGER test_fail_domain BEFORE INSERT ON cloud_accounts BEGIN SELECT RAISE(ABORT,'synthetic failure'); END;");
  try {expect((await send("/api/v1/registrations",body)).status).toBe(400);}
  finally {await env.DB.exec("DROP TRIGGER test_fail_domain;");}
  expect(await env.DB.prepare('SELECT id FROM "user" WHERE email=?').bind(body.email).first()).toBeNull();
  expect(await env.DB.prepare("SELECT registration_id FROM cloud_registrations WHERE registration_id=?").bind(body.registrationId).first()).toBeNull();
  expect((await send("/api/v1/registrations",body)).status).toBe(200);
});

test("only server role authorizes invitation admin and absent mapping stays absent",async()=>{
  const who=await account();
  const inviteRequest={expiresInSeconds:600,targetEmail:null};
  expect((await send("/api/v1/admin/invitations",inviteRequest,who.cookie)).status).toBe(403);
  await env.DB.prepare("UPDATE cloud_accounts SET is_admin=1 WHERE id=?").bind(who.accountId).run();
  const created=await send("/api/v1/admin/invitations",inviteRequest,who.cookie);expect(created.status).toBe(201);
  const invite=await created.json();expect(invite.code).toMatch(/^[a-f0-9]{64}$/);
  expect((await send(`/api/v1/admin/invitations/${invite.id}/revoke`,{},who.cookie)).status).toBe(200);
  expect((await send("/api/v1/registrations",await registration({invite}))).status).toBe(400);
  await env.DB.prepare("DELETE FROM cloud_accounts WHERE id=?").bind(who.accountId).run();
  expect((await send("/api/v1/me",undefined,who.cookie)).status).toBe(403);
  expect(await env.DB.prepare("SELECT id FROM cloud_accounts WHERE auth_subject=?").bind(who.id).first()).toBeNull();
});

test("password change revokes old sessions and login errors do not enumerate accounts",async()=>{
  const who=await account(),otherCookie=await login(who.body);
  const changed={currentPassword:who.body.password,newPassword:"NewSyntheticPassword90!",revokeOtherSessions:true};
  expect((await send("/api/auth/change-password",{...changed,revokeOtherSessions:false},who.cookie)).status).toBe(400);
  const response=await send("/api/auth/change-password",changed,who.cookie);
  expect(response.status,await response.clone().text()).toBe(200);
  expect((await send("/api/v1/me",undefined,who.cookie)).status).toBe(401);
  expect((await send("/api/v1/me",undefined,otherCookie)).status).toBe(401);
  const old=await send("/api/auth/sign-in/email",{email:who.body.email,password:who.body.password});
  const absent=await send("/api/auth/sign-in/email",{email:"absent@example.invalid",password:who.body.password});
  expect(old.status).toBe(401);expect(absent.status).toBe(401);
  expect((await old.json()).code).toBe((await absent.json()).code);
  expect(await login(who.body,changed.newPassword)).toContain("session_token=");
});

test("admin-assisted one-time reset revokes sessions and replay cannot reset twice",async()=>{
  const who=await account();
  expect((await send("/api/v1/admin/password-resets",{email:who.body.email},who.cookie)).status).toBe(403);
  await env.DB.prepare("UPDATE cloud_accounts SET is_admin=1 WHERE id=?").bind(who.accountId).run();
  const issued=await send("/api/v1/admin/password-resets",{email:who.body.email},who.cookie);
  expect(issued.status).toBe(201);const token=await issued.json();
  const request={requestId:uuid(),token:token.code,password:"ResetSyntheticPassword90!"};
  const response=await send("/api/v1/password-resets",request);
  expect(response.status,await response.clone().text()).toBe(200);
  expect(response.headers.get("set-cookie")).toBeNull();
  expect((await send("/api/v1/me",undefined,who.cookie)).status).toBe(401);
  const cookie=await login(who.body,request.password);
  expect((await send("/api/v1/password-resets",request)).status).toBe(200);
  expect((await send("/api/v1/me",undefined,cookie)).status).toBe(200);
  expect((await send("/api/v1/password-resets",{...request,requestId:uuid()})).status).toBe(400);
  expect((await send("/api/v1/password-resets",{...request,password:"OtherSyntheticPassword90!"})).status).toBe(400);
  const record=await env.DB.prepare("SELECT token_hash,consumed_at FROM cloud_password_reset_tokens WHERE id=?").bind(token.id).first();
  expect(record.token_hash).not.toBe(token.code);expect(record.consumed_at).not.toBeNull();
});

test("failed reset rolls back password session and token changes; revoked tokens fail",async()=>{
  const who=await account();
  await env.DB.prepare("UPDATE cloud_accounts SET is_admin=1 WHERE id=?").bind(who.accountId).run();
  const token=await (await send("/api/v1/admin/password-resets",{email:who.body.email},who.cookie)).json();
  const request={requestId:uuid(),token:token.code,password:"NotCommittedPassword90!"};
  await env.DB.exec("CREATE TRIGGER test_fail_reset BEFORE DELETE ON session BEGIN SELECT RAISE(ABORT,'synthetic failure'); END;");
  try{expect((await send("/api/v1/password-resets",request)).status).toBe(400);}
  finally{await env.DB.exec("DROP TRIGGER test_fail_reset;");}
  expect((await send("/api/v1/me",undefined,who.cookie)).status).toBe(200);
  expect(await login(who.body)).toContain("session_token=");
  expect((await env.DB.prepare("SELECT consumed_at FROM cloud_password_reset_tokens WHERE id=?").bind(token.id).first()).consumed_at).toBeNull();
  expect(await env.DB.prepare("SELECT request_id FROM cloud_password_reset_requests WHERE request_id=?").bind(request.requestId).first()).toBeNull();
  expect((await send(`/api/v1/admin/password-resets/${token.id}/revoke`,{},who.cookie)).status).toBe(200);
  expect((await send("/api/v1/password-resets",request)).status).toBe(400);
});

test("operator-style token insert atomically revokes all older open reset codes",async()=>{
  const who=await account();
  await env.DB.prepare("UPDATE cloud_accounts SET is_admin=1 WHERE id=?").bind(who.accountId).run();
  const old=await (await send("/api/v1/admin/password-resets",{email:who.body.email},who.cookie)).json();
  const code=randomCode(),id=uuid();
  // Same single statement as local operator CLI, exercising the shared trigger.
  await env.DB.prepare("INSERT INTO cloud_password_reset_tokens(id,token_hash,user_id,expires_at) VALUES(?,?,?,?)")
    .bind(id,await sha256(new TextEncoder().encode(code)),who.id,Date.now()+900000).run();
  expect((await env.DB.prepare("SELECT revoked_at FROM cloud_password_reset_tokens WHERE id=?").bind(old.id).first()).revoked_at).not.toBeNull();
  expect((await send("/api/v1/password-resets",{requestId:uuid(),token:old.code,password:"MustNotBeSetPassword90!"})).status).toBe(400);
  expect((await send("/api/v1/password-resets",{requestId:uuid(),token:code,password:"LatestOnlyPassword90!"})).status).toBe(200);
});
