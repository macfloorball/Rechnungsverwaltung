import { ApiError,fail } from '../domain/protocol.js';

export class D1FileLifecycle {
 constructor(database){this.database=database;}
 async replay(accountId,operationId,contentHash){
  const row=await this.database.prepare('SELECT content_hash,receipt_json FROM cloud_file_actions WHERE account_id=? AND operation_id=?').bind(accountId,operationId).first();
  if(!row)return null;
  if(row.content_hash!==contentHash)fail(409,'file_action_conflict');
  return JSON.parse(row.receipt_json);
 }
 async restoreMetadata(accountId,fileId){
  return this.database.prepare('SELECT a.*,g.object_key FROM cloud_file_assets a JOIN cloud_file_generations g ON g.account_id=a.account_id AND g.blob_id=a.blob_id AND g.id=a.generation_id WHERE a.account_id=? AND a.id=?').bind(accountId,fileId).first();
 }
 async apply(accountId,input,file=null){
  try{
   const results=await this.database.batch([
    this.database.prepare('INSERT INTO cloud_file_actions(account_id,operation_id,file_id,action,expected_revision,content_hash,checked_generation_id,checked_blob_id,checked_sha256,checked_size,checked_mime_type,checked_role,checked_entity_type) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(account_id,operation_id) DO NOTHING')
     .bind(accountId,input.operationId,input.fileId,input.action,input.expectedRevision,input.contentHash,file?.generation_id??null,file?.blob_id??null,file?.sha256??null,file?.size??null,file?.mime_type??null,file?.role??null,file?.entity_type??null),
    this.database.prepare('SELECT receipt_json FROM cloud_file_actions WHERE account_id=? AND operation_id=?').bind(accountId,input.operationId),
   ]);
   return JSON.parse(results[1].results[0].receipt_json);
  }catch(error){
   if(/cloud_file_missing/.test(error.message))throw new ApiError(404,'not_found');
   if(/cloud_file_account_inactive/.test(error.message))throw new ApiError(403,'account_inactive');
   if(/cloud_file_|constraint/i.test(error.message))throw new ApiError(409,'file_action_conflict');
   throw new ApiError(503,'storage_unavailable');
  }
 }
}
