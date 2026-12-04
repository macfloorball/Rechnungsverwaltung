import { env, exports } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { beforeAll, expect, test } from "vitest";
import { D1Invitations } from "../src/adapters/invitations.js";

// Deliberately do not import createAuth/the Better Auth core or call an auth
// handler directly: that would prime its lazy adapter graph and hide the bug.
const origin = "http://localhost:8787";
const send = (path, body, cookie) => exports.default.fetch(`${origin}${path}`, {
  method: body === undefined ? "GET" : "POST",
  headers: { Origin: origin, "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); });

test("cold health and registration do not abandon auth before the first login", async () => {
  console.info("cold-auth: health");
  const health = await send("/health");
  expect(health.status).toBe(200);
  await health.arrayBuffer();
  const email = `cold-${crypto.randomUUID()}@example.invalid`;
  const password = "SyntheticColdPassword90!";
  const invite = await new D1Invitations(env.DB).create({ expiresInSeconds: 600, targetEmail: email });

  console.info("cold-auth: registration");
  const registered = await send("/api/v1/registrations", {
    registrationId: crypto.randomUUID(), invitationCode: invite.code,
    name: "Synthetic cold account", email, password,
  });
  expect(registered.status).toBe(200);
  expect(registered.headers.has("set-cookie")).toBe(false);
  expect((await registered.json()).registered).toBe(true);

  console.info("cold-auth: first login");
  const login = await send("/api/auth/sign-in/email", { email, password });
  expect(login.status).toBe(200);
  const cookie = login.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
  const identity = await login.json();
  expect(cookie).toContain("session_token=");

  console.info("cold-auth: authenticated request");
  const principal = await send("/api/v1/me", undefined, cookie);
  expect(principal.status).toBe(200);
  const me = await principal.json();
  expect(me.id).toBe(identity.user.id);
  expect(me.accountId).toMatch(/^[a-f0-9-]{36}$/);
});
