import { betterAuth } from "better-auth";

const MAX_FILE_BYTES = 1024 * 1024;
const json = (body, status = 200) => Response.json(body, {
  status,
  headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
});

// Request-scoped auth; no credentials, real accounts or remote bindings in this spike.
export function createAuth(env) {
  return betterAuth({
    database: env.DB,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    trustedOrigins: [env.BETTER_AUTH_URL],
    emailAndPassword: { enabled: true },
    session: { cookieCache: { enabled: false } },
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },
    logger: { disabled: true },
  });
}

async function boundedBody(request, limit) {
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new RangeError("body too large");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

async function handle(request, env) {
  const url = new URL(request.url);
  // Deliberately unusable on public Worker hostnames, even after accidental deployment.
  if (env.PROTOTYPE_LOCAL_ONLY !== "true" || !["localhost", "127.0.0.1"].includes(url.hostname)) {
    return json({ error: "local_prototype_only" }, 503);
  }
  if (!env.BETTER_AUTH_SECRET || env.BETTER_AUTH_SECRET.length < 32) {
    return json({ error: "local_secret_required" }, 503);
  }
  const mutating = !["GET", "HEAD", "OPTIONS"].includes(request.method);
  if (mutating && request.headers.get("Origin") !== env.BETTER_AUTH_URL) {
    return json({ error: "origin_rejected" }, 403);
  }
  if (url.pathname === "/health" && request.method === "GET") return json({ prototype: true });

  const auth = createAuth(env);
  if (url.pathname.startsWith("/api/auth/")) {
    if (mutating) {
      const body = await boundedBody(request, 16384);
      request = new Request(request.url, { method: request.method, headers: request.headers, body });
    }
    return auth.handler(request);
  }
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return json({ error: "unauthorized" }, 401);
  if (url.pathname === "/api/v1/me" && request.method === "GET") return json({ id: session.user.id });

  if (url.pathname === "/api/v1/files" && request.method === "POST") {
    if (request.headers.get("Content-Type") !== "application/pdf") return json({ error: "pdf_required" }, 415);
    const bytes = await boundedBody(request, MAX_FILE_BYTES);
    if (new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-") return json({ error: "invalid_pdf" }, 415);
    const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
      value => value.toString(16).padStart(2, "0")).join("");
    const id = crypto.randomUUID();
    const key = `${session.user.id}/${crypto.randomUUID()}`;
    await env.FILES.put(key, bytes, { httpMetadata: { contentType: "application/pdf" } });
    try {
      await env.DB.prepare("INSERT INTO prototype_files (id, user_id, object_key, sha256, size, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(id, session.user.id, key, sha256, bytes.byteLength, new Date().toISOString()).run();
    } catch (error) {
      await env.FILES.delete(key);
      throw error;
    }
    return json({ id, sha256, size: bytes.byteLength }, 201);
  }
  const match = /^\/api\/v1\/files\/([a-f0-9-]{36})$/.exec(url.pathname);
  if (match && request.method === "GET") {
    const file = await env.DB.prepare("SELECT object_key, sha256 FROM prototype_files WHERE id = ? AND user_id = ?")
      .bind(match[1], session.user.id).first();
    if (!file) return json({ error: "not_found" }, 404);
    const object = await env.FILES.get(file.object_key);
    if (!object) return json({ error: "not_found" }, 404);
    return new Response(object.body, { headers: {
      "Content-Type": "application/pdf", "Cache-Control": "no-store",
      "Content-Disposition": "attachment; filename=prototype.pdf",
      "X-Content-Type-Options": "nosniff", "X-Content-SHA256": file.sha256,
    } });
  }
  return json({ error: "not_found" }, 404);
}

export default {
  async fetch(request, env) {
    try { return await handle(request, env); }
    catch (error) {
      return json({ error: error instanceof RangeError ? "payload_too_large" : "prototype_error" },
        error instanceof RangeError ? 413 : 500);
    }
  },
};
