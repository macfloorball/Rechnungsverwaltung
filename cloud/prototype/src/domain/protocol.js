import { entitySchemas } from "./entity-schema.js";

export class ApiError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}
export const fail = (status, code) => { throw new ApiError(status, code); };
export const MAX_GROUP_BYTES = 256 * 1024;
export const MAX_FILE_BYTES = 1024 * 1024;
export const isUuid = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
export const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
export function exactKeys(value, keys) {
  if (!object(value) || Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) fail(400, "invalid_schema");
}
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (object(value)) return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
}
export async function sha256(bytes) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), value => value.toString(16).padStart(2, "0")).join("");
}
export async function boundedBody(request, limit) {
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks = []; let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) { await reader.cancel(); fail(413, "payload_too_large"); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

function validatePayload(payload, schema) {
  exactKeys(payload, ["row", "references"]);
  exactKeys(payload.row, Object.keys(schema.columns));
  exactKeys(payload.references, Object.keys(schema.references));
  for (const [field, definition] of Object.entries(schema.columns)) {
    const scalar = payload.row[field];
    exactKeys(scalar, ["type", "value"]);
    const { type, value } = scalar;
    if (type === "null") {
      if (value !== null || !definition.nullable) fail(400, "invalid_scalar");
    } else if (type === "integer") {
      if (!["INTEGER", "REAL"].includes(definition.type) || !Number.isSafeInteger(value)) fail(400, "invalid_scalar");
    } else if (type === "real") {
      if (definition.type !== "REAL" || typeof value !== "number" || !Number.isFinite(value)) fail(400, "invalid_scalar");
    } else if (type === "text") {
      if (definition.type !== "TEXT" || typeof value !== "string") fail(400, "invalid_scalar");
    } else if (type === "blob") {
      if (definition.type !== "BLOB" || typeof value !== "string" || !/^(?:[0-9a-fA-F]{2})*$/.test(value)) fail(400, "invalid_scalar");
    } else fail(400, "invalid_scalar");
    if (field === "id" && (!Number.isSafeInteger(value) || value < 1)) fail(400, "invalid_local_key");
  }
  for (const field of Object.keys(schema.references)) {
    const reference = payload.references[field];
    if (payload.row[field].type === "null") {
      if (reference !== null) fail(400, "invalid_reference");
    } else if (!isUuid(reference) || payload.row[field].type !== "integer" || payload.row[field].value < 1) fail(400, "invalid_reference");
  }
  const values = Object.fromEntries(Object.entries(payload.row).map(([field, scalar]) => [field, scalar.value]));
  for (const field of ["is_preview", "is_archived", "is_active", "logo_enabled", "weekly_plan_generated", "manually_modified"]) {
    if (Object.hasOwn(values, field) && values[field] !== null && ![0, 1].includes(values[field])) fail(400, "invalid_boolean");
  }
  for (const field of ["hourly_rate_cents", "unit_rate_cents", "amount_cents", "total_amount_cents", "payment_due_days"]) {
    if (Object.hasOwn(values, field) && values[field] < 0) fail(400, "invalid_range");
  }
  for (const field of ["next_invoice_number", "next_number", "minimum_number"]) {
    if (Object.hasOwn(values, field) && values[field] < 1) fail(400, "invalid_range");
  }
  for (const [field, min, max] of [["year", 1, 9999], ["month", 1, 12], ["serial", 1, 12], ["start_number", 1, 12], ["weekday", 0, 6]]) {
    if (Object.hasOwn(values, field) && (values[field] < min || values[field] > max)) fail(400, "invalid_range");
  }
  if (Object.hasOwn(values, "hours") && values.hours !== null && values.hours <= 0) fail(400, "invalid_range");
  if (Object.hasOwn(values, "status") && !["planned", "completed", "cancelled"].includes(values.status)) fail(400, "invalid_status");
  if (Object.hasOwn(values, "repeat_weeks") && ![1, 2].includes(values.repeat_weeks)) fail(400, "invalid_recurrence");
  for (const field of ["training_date", "invoice_date", "start_date", "weekly_plan_date", "month_start"]) {
    if (!Object.hasOwn(values, field) || values[field] === null) continue;
    const text = values[field];
    const date = new Date(`${text}T00:00:00Z`);
    if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(text) || text.startsWith("0000-")
      || Number.isNaN(date.valueOf()) || date.toISOString().slice(0, 10) !== text
      || (field === "month_start" && !text.endsWith("-01"))) fail(400, "invalid_date");
  }
  if (values.repeat_weeks === 2 && (!values.start_date || (new Date(`${values.start_date}T00:00:00Z`).getUTCDay() + 6) % 7 !== values.weekday)) fail(400, "invalid_recurrence");
  for (const field of ["invoice_snapshot_json", "signature_json"]) {
    if (!values[field]) continue;
    try { if (!object(JSON.parse(values[field]))) fail(400, "invalid_snapshot"); }
    catch { fail(400, "invalid_snapshot"); }
  }
}

export async function validateGroup(body) {
  exactKeys(body, ["groupId", "operations"]);
  if (!isUuid(body.groupId) || !Array.isArray(body.operations) || body.operations.length < 1 || body.operations.length > 100) fail(400, "invalid_group");
  const operationIds = new Set(), entityIds = new Set();
  for (const operation of body.operations) {
    exactKeys(operation, ["operationId", "entityId", "entityType", "operation", "baseVersion", "revision", "payloadSchema", "payload"]);
    if (!isUuid(operation.operationId) || !isUuid(operation.entityId) || !Object.hasOwn(entitySchemas, operation.entityType)
      || !["upsert", "delete"].includes(operation.operation) || operation.payloadSchema !== 1
      || !Number.isSafeInteger(operation.baseVersion) || operation.baseVersion < 0 || operation.baseVersion >= Number.MAX_SAFE_INTEGER
      || !Number.isSafeInteger(operation.revision) || operation.revision < 0
      || operationIds.has(operation.operationId) || entityIds.has(operation.entityId)) fail(400, "invalid_operation");
    operationIds.add(operation.operationId); entityIds.add(operation.entityId);
    if (operation.operation === "delete") {
      if (operation.payload !== null) fail(400, "invalid_payload");
    } else validatePayload(operation.payload, entitySchemas[operation.entityType]);
  }
  const encoded = canonical(body);
  if (new TextEncoder().encode(encoded).byteLength > MAX_GROUP_BYTES) fail(413, "payload_too_large");
  return { ...body, contentHash: await sha256(new TextEncoder().encode(encoded)) };
}

export function pagination(search) {
  if ([...search.keys()].some(key => !["cursor", "limit"].includes(key)) || [...search.keys()].some(key => search.getAll(key).length !== 1)) fail(400, "invalid_query");
  const cursor = search.get("cursor") ?? "0", limit = search.get("limit") ?? "4";
  if (!/^(0|[1-9][0-9]*)$/.test(cursor) || !/^[1-4]$/.test(limit) || !Number.isSafeInteger(Number(cursor))) fail(400, "invalid_cursor");
  return { cursor: Number(cursor), limit: Number(limit) };
}
