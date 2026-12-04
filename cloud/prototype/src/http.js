import { ApiError, boundedBody, fail, isUuid, MAX_FILE_BYTES, MAX_GROUP_BYTES, pagination, validateGroup } from "./domain/protocol.js";
import { downloadFile, principalFor, uploadFile } from "./domain/services.js";

export const json = (body, status = 200) => Response.json(body, {
  status,
  headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
});

export function errorResponse(error) {
  const response = json({ error: error instanceof ApiError ? error.code : "service_unavailable" }, error instanceof ApiError ? error.status : 503);
  if (response.status === 429) response.headers.set("Retry-After", "60");
  return response;
}

export async function route(request, services, config) {
  const url = new URL(request.url);
  const mutating = !["GET", "HEAD", "OPTIONS"].includes(request.method);
  if (mutating && request.headers.get("Origin") !== config.origin) fail(403, "origin_rejected");
  if (url.pathname === "/health" && request.method === "GET") return json({ prototype: true, api: 1 });

  if (url.pathname.startsWith("/api/auth/")) {
    if (mutating) {
      const body = await boundedBody(request, 16384);
      request = new Request(request.url, { method: request.method, headers: request.headers, body });
    }
    return services.auth.handle(request);
  }
  const principal = await principalFor(request, services);
  await services.limits.consume(principal.accountId);
  if (url.pathname === "/api/v1/me" && request.method === "GET") return json({ id: principal.subject, accountId: principal.accountId });

  if (url.pathname === "/api/v1/sync/operations" && request.method === "POST") {
    if (url.search) fail(400, "invalid_query");
    if (request.headers.get("Content-Type")?.split(";")[0].trim() !== "application/json") fail(415, "json_required");
    const bytes = await boundedBody(request, MAX_GROUP_BYTES);
    let body;
    try { body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
    catch { fail(400, "invalid_json"); }
    const group = await validateGroup(body);
    return json(await services.sync.commit(principal.accountId, group));
  }
  if (url.pathname === "/api/v1/sync/changes" && request.method === "GET") {
    return json(await services.sync.changes(principal.accountId, pagination(url.searchParams)));
  }
  if (url.pathname === "/api/v1/files" && request.method === "POST") {
    if (request.headers.get("Content-Type") !== "application/pdf") fail(415, "pdf_required");
    return json(await uploadFile(principal, await boundedBody(request, MAX_FILE_BYTES), services), 201);
  }
  const match = /^\/api\/v1\/files\/([^/]+)$/.exec(url.pathname);
  if (match && isUuid(match[1]) && request.method === "GET") {
    const file = await downloadFile(principal, match[1], services);
    return new Response(file.body, { headers: {
      "Content-Type": "application/pdf", "Cache-Control": "no-store",
      "Content-Disposition": "attachment; filename=prototype.pdf",
      "X-Content-Type-Options": "nosniff", "X-Content-SHA256": file.sha256,
    } });
  }
  fail(404, "not_found");
}
