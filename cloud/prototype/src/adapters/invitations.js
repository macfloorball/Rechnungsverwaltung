import { hashPassword } from "better-auth/crypto";
import { canonical, exactKeys, fail, isUuid, sha256 } from "../domain/protocol.js";

const encoder = new TextEncoder();
export function normalizeEmail(email) {
  if (typeof email !== "string") fail(400, "invalid_request");
  const result = email.trim().toLowerCase();
  if (result.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result)) fail(400, "invalid_request");
  return result;
}
export async function keyedFingerprint(secret, value) {
  if (typeof secret !== "string" || secret.length < 32) fail(503, "local_auth_secret_required");
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(canonical(value)))), byte => byte.toString(16).padStart(2, "0")).join("");
}
export function randomCode() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, "0")).join("");
}
export function validatePassword(password) {
  if (typeof password !== "string" || password.length < 12 || password.length > 128) fail(400, "invalid_request");
}

export class D1Invitations {
  constructor(database) { this.database = database; }
  async create({ expiresInSeconds, targetEmail }) {
    if (!Number.isSafeInteger(expiresInSeconds) || expiresInSeconds < 60 || expiresInSeconds > 604800) fail(400, "invalid_request");
    const email = targetEmail === null ? null : normalizeEmail(targetEmail);
    const code = randomCode(), id = crypto.randomUUID(), expiresAt = Date.now() + expiresInSeconds * 1000;
    await this.database.prepare("INSERT INTO cloud_invitations(id,code_hash,target_email,expires_at) VALUES(?,?,?,?)")
      .bind(id, await sha256(encoder.encode(code)), email, expiresAt).run();
    return { id, code, targetEmail: email, expiresAt };
  }
  async revoke(id) {
    if (!isUuid(id)) fail(400, "invalid_request");
    const result = await this.database.prepare("UPDATE cloud_invitations SET revoked_at=unixepoch()*1000 WHERE id=? RETURNING id").bind(id).all();
    if (!result.results.length) fail(404, "not_found");
    return { revoked: true };
  }
}

export class D1Registrations {
  constructor(database, fingerprintSecret) { this.database = database; this.fingerprintSecret = fingerprintSecret; }
  async register(body) {
    exactKeys(body, ["registrationId", "invitationCode", "name", "email", "password"]);
    if (!isUuid(body.registrationId) || typeof body.invitationCode !== "string" || !/^[a-f0-9]{64}$/.test(body.invitationCode)
      || typeof body.name !== "string" || body.name.trim().length < 1 || body.name.length > 200) fail(400, "invalid_request");
    validatePassword(body.password);
    const email = normalizeEmail(body.email), name = body.name.trim();
    const invitationHash = await sha256(encoder.encode(body.invitationCode));
    // The password is deliberately untrimmed/unmodified here. A keyed HMAC is
    // not an offline-guessable fast password digest; the salted scrypt hash is
    // separate and cannot serve as a deterministic retry fingerprint.
    const fingerprint = await keyedFingerprint(this.fingerprintSecret, { version: 1, registrationId: body.registrationId, invitationHash, name, email, password: body.password });
    const passwordHash = await hashPassword(body.password);
    try {
      await this.database.batch([
        this.database.prepare("INSERT INTO cloud_registrations(registration_id,request_fingerprint,fingerprint_version,invitation_hash,email,name,user_id,credential_id,domain_id,password_hash) VALUES(?,?,1,?,?,?,?,?,?,?) ON CONFLICT(registration_id) DO NOTHING")
          .bind(body.registrationId, fingerprint, invitationHash, email, name, crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(), passwordHash),
        this.database.prepare("SELECT registration_id FROM cloud_registrations WHERE registration_id=?").bind(body.registrationId),
      ]);
    } catch { fail(400, "registration_rejected"); }
    // Registration never returns or creates a session, including after replay.
    return { registrationId: body.registrationId, registered: true };
  }
}

export class D1AuthRateLimiter {
  constructor(database, secret) { this.database = database; this.secret = secret; }
  async consume(request) {
    const address = request.headers.get("cf-connecting-ip") ?? "local-unknown";
    const scope = await keyedFingerprint(this.secret, { purpose: "auth-rate-v1", address });
    const window = Math.floor(Date.now() / 60000);
    const results = await this.database.batch([
      this.database.prepare("DELETE FROM cloud_auth_rate_limits WHERE window<?").bind(window - 1),
      this.database.prepare("INSERT INTO cloud_auth_rate_limits(scope,window,count) VALUES(?,?,1) ON CONFLICT(scope,window) DO UPDATE SET count=count+1 WHERE count<60 RETURNING count").bind(scope,window),
    ]);
    if (!results[1].results.length) fail(429,"rate_limited");
  }
}
