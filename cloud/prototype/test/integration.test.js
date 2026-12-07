import { env, exports } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { beforeAll, expect, test } from "vitest";
import { register } from "./auth-fixture.js";

const base = "http://localhost:8787";
const pdf = new TextEncoder().encode("%PDF-1.7\nSynthetic prototype bytes only\n%%EOF\n");
const send = (path, { cookie, method = "GET", body, origin = base, headers = {} } = {}) =>
  exports.default.fetch(`${base}${path}`, {
    method,
    headers: { Origin: origin, ...(cookie ? { Cookie: cookie } : {}), ...headers },
    body,
  });
const post = (path, body, cookie) => send(path, {
  method: "POST", cookie, body: JSON.stringify(body), headers: { "Content-Type": "application/json" },
});
const cookieOf = response => response.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");

beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); });

test("real local D1 + Better Auth sessions + R2 preserve bytes and isolate accounts", async () => {
  const users = [];
  for (const name of ["Alice", "Bob"]) {
    const email = `${name.toLowerCase()}@example.invalid`;
    const password = `SyntheticPasswordFor${name}87!`;
    const signup = await register((path,body) => post(path,body), { name,email,password });
    expect(signup.status, await signup.clone().text()).toBe(200);
    const login = await post("/api/auth/sign-in/email", { email, password });
    expect(login.status, await login.clone().text()).toBe(200);
    const cookie = cookieOf(login);
    expect(cookie).toContain("session_token=");
    users.push({ cookie, id: (await login.json()).user.id });
  }
  const [alice, bob] = users;
  expect(alice.id).not.toBe(bob.id);
  expect((await send("/api/v1/me")).status).toBe(401);
  const aliceMe = await (await send("/api/v1/me", { cookie: alice.cookie })).json();
  expect(aliceMe.id).toBe(alice.id);

  const expectedHash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", pdf)),
    value => value.toString(16).padStart(2, "0")).join("");
  const entityId=crypto.randomUUID(),fileId=crypto.randomUUID();
  await env.DB.prepare("INSERT INTO cloud_entities(account_id,entity_id,entity_type,version,tombstone,finalized,payload_schema,payload_json) VALUES(?,?,'invoices',1,0,1,1,'{}')").bind(aliceMe.accountId,entityId).run();
  const reserved=await post("/api/v1/files/reservations",{operationId:crypto.randomUUID(),files:[{
    fileId,role:"invoice_pdf",mimeType:"application/pdf",size:pdf.length,sha256:expectedHash,binding:{mode:"existing",entityId},
  }]},alice.cookie);
  expect(reserved.status,await reserved.clone().text()).toBe(201);
  const upload = await send(`/api/v1/files/${fileId}/content`, {
    cookie: alice.cookie, method: "PUT", body: pdf, headers: { "Content-Type": "application/pdf", "X-Upload-Id":crypto.randomUUID() },
  });
  expect(upload.status, await upload.clone().text()).toBe(200);
  const uploaded=await upload.json(),file={id:uploaded.fileId,sha256:uploaded.sha256};
  expect(file.sha256).toBe(expectedHash);
  const download = await send(`/api/v1/files/${file.id}`, { cookie: alice.cookie });
  expect(download.status).toBe(200);
  expect(new Uint8Array(await download.arrayBuffer())).toEqual(pdf);
  expect(download.headers.get("X-Content-SHA256")).toBe(expectedHash);
  expect((await send(`/api/v1/files/${file.id}`, { cookie: bob.cookie })).status).toBe(404);
  expect((await send(`/api/v1/files/${file.id}?user_id=${alice.id}`, { cookie: bob.cookie })).status).toBe(404);
  expect((await send(`/api/v1/files/${file.id}`)).status).toBe(401);
  const row = await env.DB.prepare("SELECT b.object_key FROM cloud_file_assets a JOIN cloud_file_generations b ON b.account_id=a.account_id AND b.blob_id=a.blob_id AND b.id=a.generation_id WHERE a.id = ?").bind(file.id).first();
  expect(row.object_key.startsWith(`${aliceMe.accountId}/`)).toBe(true);
  expect((await send(`/${row.object_key}`, { cookie: bob.cookie })).status).toBe(404);
  expect((await send("/api/v1/files", { cookie: alice.cookie, method: "POST", origin: "https://evil.invalid", body: pdf })).status).toBe(403);
  expect((await send(`/api/v1/files/${file.id}/content`, {
    cookie: alice.cookie, method: "PUT", body: "not a PDF", headers: { "Content-Type": "application/pdf", "X-Upload-Id":crypto.randomUUID() },
  })).status).toBe(400);
  expect((await send(`/api/v1/files/${file.id}/content`, {
    cookie: alice.cookie, method: "PUT", body: new Uint8Array(1048577), headers: { "Content-Type": "application/pdf", "X-Upload-Id":crypto.randomUUID() },
  })).status).toBe(413);
  expect((await post("/api/v1/files",{},alice.cookie)).status).toBe(404);
  const logout = await post("/api/auth/sign-out", {}, alice.cookie);
  expect(logout.status).toBe(200);
  expect((await send("/api/v1/me", { cookie: alice.cookie })).status).toBe(401);
  expect((await send(`/api/v1/files/${file.id}`, { cookie: alice.cookie })).status).toBe(401);
  expect((await send("/api/v1/me", { cookie: bob.cookie })).status).toBe(200);
});

test("prototype refuses public hostnames", async () => {
  const response = await exports.default.fetch("https://prototype.example.invalid/health");
  expect(response.status).toBe(503);
});
