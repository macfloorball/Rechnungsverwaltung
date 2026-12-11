import { ApiError, boundedBody, exactKeys, fail, isUuid, MAX_GROUP_BYTES, pagination, validateGroup } from "./domain/protocol.js";
import { principalFor } from "./domain/services.js";
import { reserveFiles } from "./domain/file-reservations.js";
import { changeFileLifecycle } from "./domain/file-lifecycle.js";
import { expireStaging } from "./domain/staging-expiry.js";
import { prepareGenerationRotation } from "./domain/generation-rotation.js";

export const json = (body, status = 200) => Response.json(body, {
  status,
  headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
});

export function errorResponse(error) {
  const response = json({ error: error instanceof ApiError ? error.code : "service_unavailable" }, error instanceof ApiError ? error.status : 503);
  if (response.status === 429) response.headers.set("Retry-After", "60");
  return response;
}

async function jsonBody(request, limit = 16384) {
  if (request.headers.get("Content-Type")?.split(";")[0].trim() !== "application/json") fail(415,"json_required");
  const bytes = await boundedBody(request,limit);
  try { return JSON.parse(new TextDecoder("utf-8",{ fatal:true }).decode(bytes)); }
  catch { fail(400,"invalid_json"); }
}
const authRoutes = new Set([
  "POST /api/auth/sign-in/email", "POST /api/auth/sign-out", "GET /api/auth/get-session",
  "GET /api/auth/list-sessions", "POST /api/auth/revoke-session", "POST /api/auth/revoke-sessions",
  "POST /api/auth/revoke-other-sessions", "POST /api/auth/change-password",
]);

export async function route(request, services, config) {
  const url = new URL(request.url);
  const mutating = !["GET", "HEAD", "OPTIONS"].includes(request.method);
  if (mutating && request.headers.get("Origin") !== config.origin) fail(403, "origin_rejected");
  if (url.pathname === "/health" && request.method === "GET") return json({ prototype: true, api: 1 });

  if (url.pathname.startsWith("/api/auth/")) {
    if (!authRoutes.has(`${request.method} ${url.pathname}`)) fail(404,"not_found");
    if (url.search) fail(400,"invalid_query");
    await services.authLimits.consume(request);
    if (mutating) {
      let body = await boundedBody(request, 16384);
      if (url.pathname === "/api/auth/change-password") {
        let value;
        try { value = JSON.parse(new TextDecoder().decode(body)); } catch { fail(400,"invalid_json"); }
        exactKeys(value,["currentPassword","newPassword","revokeOtherSessions"]);
        if (value.revokeOtherSessions !== true) fail(400,"session_revocation_required");
        body = new TextEncoder().encode(JSON.stringify(value));
      }
      request = new Request(request.url, { method: request.method, headers: request.headers, body });
    }
    return services.auth.handle(request);
  }
  if (url.pathname === "/api/v1/registrations" && request.method === "POST") {
    if (url.search) fail(400,"invalid_query");
    await services.authLimits.consume(request);
    return json(await services.registrations.register(await jsonBody(request)));
  }
  if(url.pathname==="/api/v1/password-resets"&&request.method==="POST"){
    if(url.search)fail(400,"invalid_query");
    await services.authLimits.consume(request);
    return json(await services.passwordResets.reset(await jsonBody(request)));
  }
  const principal = await principalFor(request, services);
  await services.limits.consume(principal.accountId);
  if (url.pathname === "/api/v1/admin/invitations" && request.method === "POST") {
    if (!principal.admin) fail(403,"admin_required");
    const body = await jsonBody(request);
    exactKeys(body,["expiresInSeconds","targetEmail"]);
    return json(await services.invitations.create(body),201);
  }
  const revokeInvitation = /^\/api\/v1\/admin\/invitations\/([^/]+)\/revoke$/.exec(url.pathname);
  if (revokeInvitation && request.method === "POST") {
    if (!principal.admin) fail(403,"admin_required");
    return json(await services.invitations.revoke(revokeInvitation[1]));
  }
  if(url.pathname==="/api/v1/admin/password-resets"&&request.method==="POST"){
    if(!principal.admin)fail(403,"admin_required");
    const body=await jsonBody(request);exactKeys(body,["email"]);
    return json(await services.passwordResets.create(body.email),201);
  }
  const revokeReset=/^\/api\/v1\/admin\/password-resets\/([^/]+)\/revoke$/.exec(url.pathname);
  if(revokeReset&&request.method==="POST"){
    if(!principal.admin)fail(403,"admin_required");
    return json(await services.passwordResets.revoke(revokeReset[1]));
  }
  if (url.pathname === "/api/v1/me" && request.method === "GET") return json({ id: principal.subject, accountId: principal.accountId });
  if(url.pathname==='/api/v1/imports'&&request.method==='POST'){
    if(url.search)fail(400,'invalid_query');
    return json(await services.imports.start(principal,await jsonBody(request)),201);
  }
  const importGraph=/^\/api\/v1\/imports\/([^/]+)\/validate\/graph\/v1$/.exec(url.pathname);
  if(importGraph&&request.method==='POST'){
    if(url.search)fail(400,'invalid_query');
    return json(await services.importGraph.validate(principal,importGraph[1],await jsonBody(request)));
  }
  const importEntities=/^\/api\/v1\/imports\/([^/]+)\/validate\/entities\/v1$/.exec(url.pathname);
  if(importEntities&&request.method==='POST'){
    if(url.search)fail(400,'invalid_query');
    return json(await services.importEntities.validate(principal,importEntities[1],await jsonBody(request)));
  }
  const importValidation=/^\/api\/v1\/imports\/([^/]+)\/validate\/v1$/.exec(url.pathname);
  if(importValidation&&request.method==='POST'){
    if(url.search)fail(400,'invalid_query');
    return json(await services.importValidation.validate(principal,importValidation[1],await jsonBody(request)));
  }
  const importPacket=/^\/api\/v1\/imports\/([^/]+)\/packets\/(0|[1-9][0-9]*)$/.exec(url.pathname);
  if(importPacket&&request.method==='PUT'){
    if(url.search)fail(400,'invalid_query');
    return json(await services.imports.packet(principal,importPacket[1],Number(importPacket[2]),request));
  }
  const importAbort=/^\/api\/v1\/imports\/([^/]+)\/abort$/.exec(url.pathname);
  if(importAbort&&request.method==='POST'){
    if(url.search)fail(400,'invalid_query');
    return json(await services.imports.abort(principal,importAbort[1],await jsonBody(request)));
  }
  const importStatus=/^\/api\/v1\/imports\/([^/]+)$/.exec(url.pathname);
  if(importStatus&&request.method==='GET'){
    if(url.search)fail(400,'invalid_query');
    return json(await services.imports.status(principal,importStatus[1]));
  }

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
  if(url.pathname==="/api/v1/files/reservations"&&request.method==="POST"){
    if(url.search)fail(400,"invalid_query");
    return json(await reserveFiles(principal,await jsonBody(request,MAX_GROUP_BYTES),services.fileReservations),201);
  }
  if(url.pathname==='/api/v1/files/generations/cleanup'&&request.method==='POST'){
    if(url.search)fail(400,'invalid_query');
    return json(await services.generationPurge.cleanup(principal,await jsonBody(request)));
  }
  if(url.pathname==='/api/v1/files/generations/rotate'&&request.method==='POST'){
    if(url.search)fail(400,'invalid_query');
    return json(await prepareGenerationRotation(principal,await jsonBody(request),services.generationRotation));
  }
  if(url.pathname==='/api/v1/files/staging/expire'&&request.method==='POST'){
    if(url.search)fail(400,'invalid_query');
    return json(await expireStaging(principal,await jsonBody(request),services.stagingExpiry));
  }
  const binding=/^\/api\/v1\/files\/([^/]+)\/bind$/.exec(url.pathname);
  if(binding&&request.method==="POST"){
    if(url.search)fail(400,"invalid_query");
    return json(await services.fileBindings.bind(principal,binding[1],await jsonBody(request)));
  }
  const lifecycle=/^\/api\/v1\/files\/([^/]+)\/(trash|restore)$/.exec(url.pathname);
  if(lifecycle&&request.method==="POST"){
    if(url.search)fail(400,"invalid_query");
    return json(await changeFileLifecycle(principal,lifecycle[1],lifecycle[2],await jsonBody(request),services.fileLifecycle,services.fileTransfers));
  }
  const uploadMatch=/^\/api\/v1\/files\/([^/]+)\/content$/.exec(url.pathname);
  if(uploadMatch&&request.method==="PUT"){
    if(url.search)fail(400,"invalid_query");
    return json(await services.fileTransfers.upload(principal,uploadMatch[1],request.headers.get("X-Upload-Id"),request));
  }
  const recovery=/^\/api\/v1\/files\/([^/]+)\/(recover|cleanup)$/.exec(url.pathname);
  if(recovery&&request.method==="POST"){
    if(url.search)fail(400,"invalid_query");
    const body=await jsonBody(request);
    exactKeys(body,recovery[2]==="cleanup"&&body!==null&&typeof body==="object"&&Object.hasOwn(body,"after")?["uploadId","after"]:["uploadId"]);
    return json(await services.fileTransfers[recovery[2]](principal,recovery[1],body.uploadId,body.after??null));
  }
  const match = /^\/api\/v1\/files\/([^/]+)$/.exec(url.pathname);
  if (match && isUuid(match[1]) && request.method === "GET") {
    const file = await services.fileTransfers.download(principal,match[1]);
    return new Response(file.bytes, { headers: {
      "Content-Type": file.mimeType, "Cache-Control": "no-store",
      "Content-Disposition": "attachment; filename=verified-file",
      "X-Content-Type-Options": "nosniff", "X-Content-SHA256": file.sha256,
    } });
  }
  fail(404, "not_found");
}
