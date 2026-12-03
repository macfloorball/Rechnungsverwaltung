import { ApiError, fail } from "../domain/protocol.js";
import { entitySchemas } from "../domain/entity-schema.js";

function repositoryError(error) {
  if (/cloud_account_inactive/.test(error.message)) return new ApiError(403, "account_inactive");
  if (/cloud_(replay_conflict|operation_reused|version_conflict|finalized_immutable|reference_conflict)|FOREIGN KEY constraint/.test(error.message)) return new ApiError(409, "sync_conflict");
  return new ApiError(503, "storage_unavailable");
}

export class D1Accounts {
  constructor(database) { this.database = database; }
  async resolve(subject) {
    // Local reference provisioning only. #90 moves creation into the invited
    // registration flow. Existing inactive mappings can never be reactivated.
    const results = await this.database.batch([
      this.database.prepare("INSERT INTO cloud_accounts(id,auth_subject) VALUES(?,?) ON CONFLICT(auth_subject) DO NOTHING").bind(crypto.randomUUID(), subject),
      this.database.prepare("SELECT id,is_active FROM cloud_accounts WHERE auth_subject=?").bind(subject),
    ]);
    const row = results[1].results[0];
    return row ? { id: row.id, active: row.is_active === 1 } : null;
  }
}

export class D1SyncRepository {
  constructor(database) { this.database = database; }
  async commit(accountId, group) {
    const operations = group.operations.map(op => ({ ...op, referenceTypes: entitySchemas[op.entityType].references }));
    try {
      const results = await this.database.batch([
        this.database.prepare("INSERT INTO cloud_groups(account_id,group_id,content_hash,operations_json) VALUES(?,?,?,?) ON CONFLICT(account_id,group_id) DO NOTHING")
          .bind(accountId, group.groupId, group.contentHash, JSON.stringify(operations)),
        this.database.prepare("SELECT receipt_json FROM cloud_groups WHERE account_id=? AND group_id=?").bind(accountId, group.groupId),
      ]);
      return JSON.parse(results[1].results[0].receipt_json);
    } catch (error) { throw repositoryError(error); }
  }
  async changes(accountId, { cursor, limit }) {
    const results = await this.database.batch([
      this.database.prepare("SELECT cursor FROM cloud_heads WHERE account_id=?").bind(accountId),
      this.database.prepare("SELECT group_id,cursor,operations_json FROM cloud_groups WHERE account_id=? AND cursor>? ORDER BY cursor LIMIT ?").bind(accountId, cursor, limit + 1),
    ]);
    const head = results[0].results[0]?.cursor ?? 0;
    if (cursor > head) fail(400, "invalid_cursor");
    const rows = results[1].results.slice(0, limit);
    return {
      groups: rows.map(row => ({ groupId: row.group_id, cursor: row.cursor, operations: JSON.parse(row.operations_json).map(({ referenceTypes, ...op }) => ({ ...op, version: op.baseVersion + 1 })) })),
      nextCursor: rows.at(-1)?.cursor ?? cursor,
      hasMore: results[1].results.length > limit,
    };
  }
}

export class D1FileRepository {
  constructor(database) { this.database = database; }
  async insert(accountId, file) {
    await this.database.prepare("INSERT INTO cloud_files(id,account_id,object_key,sha256,size,created_at) VALUES(?,?,?,?,?,?)")
      .bind(file.id, accountId, file.key, file.sha256, file.size, new Date().toISOString()).run();
  }
  async find(accountId, id) {
    const row = await this.database.prepare("SELECT object_key,sha256 FROM cloud_files WHERE account_id=? AND id=?").bind(accountId, id).first();
    return row ? { key: row.object_key, sha256: row.sha256 } : null;
  }
}

export class D1RateLimiter {
  constructor(database) { this.database = database; }
  async consume(accountId, now = Date.now()) {
    const window = Math.floor(now / 60000);
    const results = await this.database.batch([
      this.database.prepare("DELETE FROM cloud_rate_limits WHERE account_id=? AND window<?").bind(accountId, window - 1),
      this.database.prepare("INSERT INTO cloud_rate_limits(account_id,bucket,window,count) VALUES(?,'api',?,1) ON CONFLICT(account_id,bucket,window) DO UPDATE SET count=count+1 WHERE count<60 RETURNING count")
        .bind(accountId, window),
    ]);
    if (results[1].results.length === 0) fail(429, "rate_limited");
  }
}
