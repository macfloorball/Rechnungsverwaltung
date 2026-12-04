import { env, exports } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { beforeAll, expect, test } from "vitest";
import { entitySchemas } from "../src/domain/entity-schema.js";
import { D1RateLimiter } from "../src/adapters/d1.js";
import { register } from "./auth-fixture.js";

const base = "http://localhost:8787";
const uuid = () => crypto.randomUUID();
const send = (cookie, path, body) => exports.default.fetch(`${base}${path}`, {
  method: body === undefined ? "GET" : "POST",
  headers: { Origin: base, ...(cookie ? { Cookie: cookie } : {}), "Content-Type": "application/json" },
  ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
});
async function user() {
  const name = uuid();
  const credentials = { name, email: `${name}@example.invalid`, password: "SyntheticPassword89!" };
  const response = await register((path,body) => send(null,path,body), credentials);
  expect(response.status, await response.clone().text()).toBe(200);
  const login = await send(null,"/api/auth/sign-in/email",{ email:credentials.email,password:credentials.password });
  expect(login.status,await login.clone().text()).toBe(200);
  const cookie = login.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
  const me = await send(cookie, "/api/v1/me");
  expect(me.status).toBe(200);
  return { cookie, ...(await me.json()) };
}
function payload(type, patch = {}, references = {}) {
  const schema = entitySchemas[type], row = {}, refs = {};
  for (const [field, definition] of Object.entries(schema.columns)) {
    let value = definition.nullable ? null : definition.type === "TEXT" ? "" : definition.type === "BLOB" ? "" : 1;
    if (field === "year") value = 2026;
    if (field === "weekday") value = 0;
    if (["logo_enabled", "is_archived"].includes(field)) value = 0;
    if (["invoice_date", "training_date", "month_start"].includes(field)) value = "2026-01-01";
    if (["created_at", "updated_at"].includes(field)) value = "2026-01-01 00:00:00";
    if (field === "status") value = "planned";
    if (Object.hasOwn(patch, field)) value = patch[field];
    if (Object.hasOwn(schema.references, field)) {
      refs[field] = references[field] ?? null;
      value = refs[field] === null ? null : patch[field] ?? 1;
    }
    row[field] = { type: value === null ? "null" : definition.type === "INTEGER" ? "integer" : definition.type === "REAL" ? "real" : definition.type === "BLOB" ? "blob" : "text", value };
  }
  return { row, references: refs };
}
function operation(type, data, { id = uuid(), version = 0, operationId = uuid(), operation: action = "upsert" } = {}) {
  return { operationId, entityId: id, entityType: type, operation: action, baseVersion: version, revision: 1, payloadSchema: 1, payload: data };
}
const group = (...operations) => ({ groupId: uuid(), operations });
const commit = (who, body) => send(who.cookie, "/api/v1/sync/operations", body);
const changes = (who, query = "") => send(who.cookie, `/api/v1/sync/changes${query}`);
async function success(response) {
  expect(response.status, await response.clone().text()).toBe(200);
  return response.json();
}
async function seed(who) {
  const org = uuid(), activity = uuid();
  const initial = group(
    operation("organizations", payload("organizations", { name: "Synthetic" }), { id: org }),
    operation("activity_types", payload("activity_types", { name: "Activity" }, { organization_id: org }), { id: activity }),
  );
  return { org, activity, initial, receipt: await success(await commit(who, initial)) };
}

beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); });

test("account principals isolate identical IDs and account-local cursors", async () => {
  const alice = await user(), bob = await user();
  expect(alice.accountId).not.toBe(bob.accountId);
  const shared = group(operation("organizations", payload("organizations", { name: "Alice" })));
  expect((await success(await commit(alice, shared))).cursor).toBe(1);
  expect((await success(await changes(bob))).groups).toEqual([]);
  const bobCopy = structuredClone(shared);
  bobCopy.operations[0].payload.row.name.value = "Bob";
  expect((await success(await commit(bob, bobCopy))).cursor).toBe(1);
  const alicePage = await success(await changes(alice));
  const bobPage = await success(await changes(bob));
  expect(alicePage.groups[0].operations[0].payload.row.name.value).toBe("Alice");
  expect(bobPage.groups[0].operations[0].payload.row.name.value).toBe("Bob");
  expect((await commit(bob, { ...group(operation("organizations", payload("organizations"))), accountId: alice.accountId })).status).toBe(400);
  expect((await changes(bob, `?account_id=${alice.accountId}`)).status).toBe(400);
  expect((await changes(bob, "?cursor=2")).status).toBe(400);
  expect((await send(null, "/api/v1/sync/changes")).status).toBe(401);
  await env.DB.prepare("UPDATE cloud_accounts SET is_active=0 WHERE id=?").bind(bob.accountId).run();
  expect((await changes(bob)).status).toBe(403);
});

test("unchanged full-group replay returns original receipt after newer commits", async () => {
  const who = await user();
  const { org, initial, receipt } = await seed(who);
  const update = group(operation("organizations", payload("organizations", { name: "Updated" }), { id: org, version: 1 }));
  expect((await success(await commit(who, update))).cursor).toBe(2);
  expect(await success(await commit(who, initial))).toEqual(receipt);
  const changed = structuredClone(initial); changed.operations[0].payload.row.name.value = "Changed replay";
  expect((await commit(who, changed)).status).toBe(409);
  expect((await commit(who, { ...initial, operations: [...initial.operations].reverse() })).status).toBe(409);
  expect((await commit(who, { ...initial, groupId: uuid() })).status).toBe(409);
  const page = await success(await changes(who));
  expect(page.groups).toHaveLength(2);
  expect(page.nextCursor).toBe(2);
});

test("concurrent optimistic updates produce one winner and concurrent retries one receipt", async () => {
  const who = await user();
  const { org } = await seed(who);
  const attempts = ["DeviceA", "DeviceB"].map(name => group(operation("organizations", payload("organizations", { name }), { id: org, version: 1 })));
  const responses = await Promise.all(attempts.map(body => commit(who, body)));
  expect(responses.map(response => response.status).sort()).toEqual([200, 409]);
  const stored = await env.DB.prepare("SELECT version,payload_json FROM cloud_entities WHERE account_id=? AND entity_id=?").bind(who.accountId, org).first();
  expect(stored.version).toBe(2);
  expect(["DeviceA", "DeviceB"]).toContain(JSON.parse(stored.payload_json).row.name.value);
  const once = group(operation("organizations", payload("organizations", { name: "One creation" })));
  const retries = await Promise.all([commit(who, once), commit(who, once)]);
  expect(await success(retries[0])).toEqual(await success(retries[1]));
  expect((await success(await changes(who))).groups).toHaveLength(3);
});

test("late reference failure rolls back entities, operation ledger, group and cursor", async () => {
  const who = await user();
  const { activity } = await seed(who);
  const invalid = group(
    operation("organizations", payload("organizations", { name: "Must rollback" })),
    operation("activity_types", payload("activity_types", { name: "Wrong target type" }, { organization_id: activity })),
  );
  const result = await commit(who, invalid);
  expect(result.status).toBe(409);
  expect(await result.text()).not.toMatch(/SELECT|INSERT|D1|constraint|cloud_/);
  expect((await env.DB.prepare("SELECT count(*) AS n FROM cloud_entities WHERE account_id=?").bind(who.accountId).first()).n).toBe(2);
  expect((await env.DB.prepare("SELECT count(*) AS n FROM cloud_operations WHERE account_id=?").bind(who.accountId).first()).n).toBe(2);
  const page = await success(await changes(who)); expect(page.groups).toHaveLength(1); expect(page.nextCursor).toBe(1);
  const bob = await user();
  const foreign = group(operation("activity_types", payload("activity_types", {}, { organization_id: activity })));
  expect((await commit(bob, foreign)).status).toBe(409);
  expect((await success(await changes(bob))).groups).toEqual([]);
});

test("whole-group pagination and tombstones do not resurrect deleted identities", async () => {
  const who = await user();
  const { org, activity } = await seed(who);
  const deleted = group(
    operation("organizations", null, { id: org, version: 1, operation: "delete" }),
    operation("activity_types", null, { id: activity, version: 1, operation: "delete" }),
  );
  await success(await commit(who, deleted));
  const first = await success(await changes(who, "?limit=1"));
  expect(first.groups).toHaveLength(1); expect(first.groups[0].operations).toHaveLength(2); expect(first.hasMore).toBe(true);
  const second = await success(await changes(who, `?cursor=${first.nextCursor}&limit=1`));
  expect(second.groups[0].operations).toHaveLength(2);
  expect(second.groups[0].operations.every(op => op.operation === "delete" && op.payload === null)).toBe(true);
  expect(second.hasMore).toBe(false); expect(second.nextCursor).toBe(2);
  expect((await commit(who, group(operation("organizations", payload("organizations"), { id: org, version: 2 })))).status).toBe(409);
  expect((await commit(who, group(operation("organizations", payload("organizations"), { version: 1 })))).status).toBe(409);
});

test("first finalized invoice aggregate permits forward references then becomes immutable", async () => {
  const who = await user();
  const org = uuid(), invoice = uuid(), item = uuid();
  const invoicePayload = payload("invoices", { is_preview: 0, invoice_snapshot_json: '{"name":"Historical"}' }, { organization_id: org });
  const itemPayload = payload("invoice_items", {}, { organization_id: org, invoice_id: invoice });
  const original = group(
    operation("invoice_items", itemPayload, { id: item }),
    operation("invoices", invoicePayload, { id: invoice }),
    operation("organizations", payload("organizations"), { id: org }),
  );
  const receipt = await success(await commit(who, original)); expect(receipt.operations).toHaveLength(3);
  expect((await commit(who, group(operation("invoices", invoicePayload, { id: invoice, version: 1 })))).status).toBe(409);
  expect((await commit(who, group(operation("invoice_items", itemPayload, { id: item, version: 1 })))).status).toBe(409);
  expect((await commit(who, group(operation("invoice_items", itemPayload)))).status).toBe(409);
  expect((await commit(who, group(operation("invoices", null, { id: invoice, version: 1, operation: "delete" })))).status).toBe(409);
  expect(await success(await commit(who, original))).toEqual(receipt);
});

test("strict protocol rejects invalid data, owner fields, cursor tricks and oversized bodies", async () => {
  const who = await user();
  const valid = group(operation("organizations", payload("organizations")));
  const bad = [];
  bad.push({ ...valid, accountId: uuid() });
  const invalidUuid = structuredClone(valid); invalidUuid.operations[0].entityId = "not-a-uuid"; bad.push(invalidUuid);
  const wrongSchema = structuredClone(valid); wrongSchema.operations[0].payloadSchema = 2; bad.push(wrongSchema);
  const invalidBool = structuredClone(valid); invalidBool.operations[0].payload.row.is_archived.value = 2; bad.push(invalidBool);
  const invalidBlob = structuredClone(valid); invalidBlob.operations[0].payload.row.logo_data = { type: "blob", value: "ZZ" }; bad.push(invalidBlob);
  const invalidInvoice = group(operation("invoices", payload("invoices", { is_preview: 2 }, { organization_id: uuid() }))); bad.push(invalidInvoice);
  const invalidMonth = group(operation("invoices", payload("invoices", { month: 99 }, { organization_id: uuid() }))); bad.push(invalidMonth);
  const invalidDate = group(operation("invoices", payload("invoices", { invoice_date: "2026-02-31" }, { organization_id: uuid() }))); bad.push(invalidDate);
  const duplicate = structuredClone(valid); duplicate.operations.push({ ...duplicate.operations[0], operationId: uuid() }); bad.push(duplicate);
  bad.push({ groupId: uuid(), operations: Array.from({ length: 101 }, () => operation("organizations", payload("organizations"))) });
  for (const body of bad) expect((await commit(who, body)).status).toBe(400);
  expect((await commit(who, "{")).status).toBe(400);
  expect((await commit(who, group(operation("organizations", payload("organizations", { name: "x".repeat(262145) }))))).status).toBe(413);
  for (const query of ["?cursor=-1", "?cursor=1e2", "?cursor=9007199254740992", "?limit=5", "?limit=1&limit=2", "?cursor=99"]) {
    expect((await changes(who, query)).status).toBe(400);
  }
  expect((await success(await changes(who))).groups).toEqual([]);
});

test("account rate limits are atomic and sanitized without blocking other accounts", async () => {
  const alice = await user(), bob = await user();
  const limiter = new D1RateLimiter(env.DB);
  await env.DB.prepare("INSERT INTO cloud_rate_limits(account_id,bucket,window,count) VALUES(?,'api',123,59)").bind(alice.accountId).run();
  const results = await Promise.allSettled([limiter.consume(alice.accountId, 123 * 60000), limiter.consume(alice.accountId, 123 * 60000)]);
  expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
  expect(results.find(result => result.status === "rejected").reason.status).toBe(429);
  expect((await changes(bob)).status).toBe(200);
  const window = Math.floor(Date.now() / 60000);
  for (const value of [window, window + 1]) await env.DB.prepare("INSERT INTO cloud_rate_limits(account_id,bucket,window,count) VALUES(?,'api',?,60) ON CONFLICT(account_id,bucket,window) DO UPDATE SET count=60").bind(alice.accountId, value).run();
  const response = await changes(alice); expect(response.status).toBe(429); expect(response.headers.get("Retry-After")).toBe("60");
  expect(await response.json()).toEqual({ error: "rate_limited" });
});
