import { fail, sha256 } from "./protocol.js";

// Ports are ordinary objects. No Cloudflare bindings or provider-specific SQL
// enter these services or the HTTP router.
export async function principalFor(request, { auth, accounts }) {
  const identity = await auth.authenticate(request);
  if (!identity) fail(401, "unauthorized");
  const principal = await accounts.resolve(identity.subject);
  if (!principal || !principal.active) fail(403, "account_inactive");
  return { accountId: principal.id, subject: identity.subject, admin: principal.admin === true };
}

export async function uploadFile(principal, bytes, { files, objects }) {
  if (new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-") fail(415, "invalid_pdf");
  const id = crypto.randomUUID();
  const key = `${principal.accountId}/${crypto.randomUUID()}`;
  const hash = await sha256(bytes);
  await objects.put(key, bytes, "application/pdf");
  try { await files.insert(principal.accountId, { id, key, sha256: hash, size: bytes.byteLength }); }
  catch (error) { await objects.delete(key); throw error; }
  return { id, sha256: hash, size: bytes.byteLength };
}

export async function downloadFile(principal, id, { files, objects }) {
  const metadata = await files.find(principal.accountId, id);
  if (!metadata) fail(404, "not_found");
  const object = await objects.get(metadata.key);
  if (!object) fail(404, "not_found");
  return { body: object.body, sha256: metadata.sha256 };
}
