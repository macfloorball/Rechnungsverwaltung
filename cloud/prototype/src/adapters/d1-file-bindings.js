import {ApiError,fail} from '../domain/protocol.js';

export class D1FileBindings {
 constructor(database){this.database=database;}
 async replay(accountId,operationId,contentHash){
  const row=await this.database.prepare('SELECT content_hash,receipt_json FROM cloud_file_bindings WHERE account_id=? AND operation_id=?').bind(accountId,operationId).first();
  if(!row)return null;
  if(row.content_hash!==contentHash)fail(409,'file_binding_conflict');
  return JSON.parse(row.receipt_json);
 }
 async bind(accountId,input,file){
  try{
   const results=await this.database.batch([
    this.database.prepare('INSERT INTO cloud_file_bindings(account_id,operation_id,file_id,entity_id,expected_revision,content_hash,checked_blob_id,checked_sha256,checked_size,checked_mime_type,checked_role,checked_entity_type,checked_generation_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(account_id,operation_id) DO NOTHING')
     .bind(accountId,input.operationId,input.fileId,input.entityId,input.expectedRevision,input.contentHash,file.blob_id,file.sha256,file.size,file.mime_type,file.role,file.entity_type,file.generation_id),
    this.database.prepare('SELECT receipt_json FROM cloud_file_bindings WHERE account_id=? AND operation_id=?').bind(accountId,input.operationId),
   ]);
   return JSON.parse(results[1].results[0].receipt_json);
  }catch(error){
   if(/cloud_file_missing/.test(error.message))throw new ApiError(404,'not_found');
   if(/cloud_file_account_inactive/.test(error.message))throw new ApiError(403,'account_inactive');
   if(/cloud_file_|cloud_staging_|constraint/i.test(error.message))throw new ApiError(409,'file_binding_conflict');
   throw new ApiError(503,'storage_unavailable');
  }
 }
}
