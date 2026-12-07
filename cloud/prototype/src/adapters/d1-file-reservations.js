import { ApiError } from "../domain/protocol.js";

export class D1FileReservations {
  constructor(database) { this.database=database; }
  async reserve(accountId,reservation) {
    const files=reservation.files.map(file=>({...file,blobCandidate:crypto.randomUUID(),objectKeyCandidate:`${accountId}/${crypto.randomUUID()}`}));
    try {
      const results=await this.database.batch([
        this.database.prepare("INSERT INTO cloud_file_reservations(account_id,operation_id,content_hash,files_json) VALUES(?,?,?,?) ON CONFLICT(account_id,operation_id) DO NOTHING")
          .bind(accountId,reservation.operationId,reservation.contentHash,JSON.stringify(files)),
        this.database.prepare("SELECT receipt_json FROM cloud_file_reservations WHERE account_id=? AND operation_id=?").bind(accountId,reservation.operationId),
      ]);
      return JSON.parse(results[1].results[0].receipt_json);
    } catch (error) {
      if (/cloud_file_account_inactive/.test(error.message)) throw new ApiError(403,"account_inactive");
      if (/cloud_file_|constraint/i.test(error.message)) throw new ApiError(409,"file_reservation_conflict");
      throw new ApiError(503,"storage_unavailable");
    }
  }
  async findAvailable(accountId,fileId) {
    const row=await this.database.prepare("SELECT a.id,a.blob_id,a.role,a.mime_type,a.sha256,a.size,a.generation_id,g.object_key FROM cloud_file_assets a JOIN cloud_file_blobs b ON b.account_id=a.account_id AND b.id=a.blob_id AND b.sha256=a.sha256 AND b.size=a.size JOIN cloud_file_generations g ON g.account_id=a.account_id AND g.blob_id=a.blob_id AND g.id=a.generation_id JOIN cloud_entities e ON e.account_id=a.account_id AND e.entity_id=a.entity_id AND e.entity_type=a.entity_type AND e.tombstone=0 WHERE a.account_id=? AND a.id=? AND a.binding_state='bound' AND a.status='available' AND g.status='verified' AND g.verified_at IS NOT NULL")
      .bind(accountId,fileId).first();
    return row;
  }
}
