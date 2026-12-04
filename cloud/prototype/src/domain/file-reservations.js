import { canonical, exactKeys, fail, isUuid, sha256 } from "./protocol.js";

export const FILE_ROLES = {
  invoice_pdf: { entityType: "invoices", types: ["application/pdf"], maxBytes: 10000000 },
  profile_logo: { entityType: "organizations", types: ["image/png", "image/jpeg"], maxBytes: 2000000 },
  invoice_logo_snapshot: { entityType: "invoices", types: ["image/png", "image/jpeg"], maxBytes: 2000000 },
  profile_signature: { entityType: "organizations", types: ["image/png"], maxBytes: 2000000 },
  invoice_signature: { entityType: "invoices", types: ["image/png"], maxBytes: 2000000 },
};
export const FILE_IMAGE_LIMITS = { maxWidth: 4000, maxHeight: 4000, maxPixels: 16000000 };
export const NORMAL_FILE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

// Inactive domain entrypoint. No HTTP handler or R2 upload is enabled by this
// foundation; byte validation and atomic publication follow in the next unit.
export async function reserveFiles(principal, body, repository) {
  exactKeys(body, ["operationId", "files"]);
  if (!principal || !isUuid(principal.accountId)) fail(401,"unauthorized");
  if (!isUuid(body.operationId) || !Array.isArray(body.files) || body.files.length < 1 || body.files.length > 100) fail(400,"invalid_file_reservation");
  const ids=new Set();
  for (const file of body.files) {
    exactKeys(file,["fileId","role","mimeType","size","sha256","binding"]);
    if (!isUuid(file.fileId) || ids.has(file.fileId) || !Object.hasOwn(FILE_ROLES,file.role)) fail(400,"invalid_file_reservation");
    ids.add(file.fileId);
    const policy=FILE_ROLES[file.role];
    if (!policy.types.includes(file.mimeType) || !Number.isSafeInteger(file.size) || file.size<1 || file.size>policy.maxBytes
      || typeof file.sha256!=="string" || !/^[a-f0-9]{64}$/.test(file.sha256)) fail(400,"invalid_file_metadata");
    exactKeys(file.binding,["mode","entityId"]);
    if (file.binding.mode==="existing") {
      if (!isUuid(file.binding.entityId)) fail(400,"invalid_file_binding");
    } else if (file.binding.mode!=="staging" || file.binding.entityId!==null) fail(400,"invalid_file_binding");
  }
  const encoded=canonical(body);
  if (new TextEncoder().encode(encoded).byteLength>256*1024) fail(413,"payload_too_large");
  return repository.reserve(principal.accountId,{
    operationId:body.operationId,contentHash:await sha256(new TextEncoder().encode(encoded)),
    files:body.files.map(file=>({...file,entityType:FILE_ROLES[file.role].entityType})),
  });
}
