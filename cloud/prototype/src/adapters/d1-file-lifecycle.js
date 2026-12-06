import { ApiError } from '../domain/protocol.js';

export class D1FileLifecycle {
 constructor(database){this.database=database;}
 async apply(accountId,input){
  try{
   const results=await this.database.batch([
    this.database.prepare('INSERT INTO cloud_file_actions(account_id,operation_id,file_id,action,expected_revision,content_hash) VALUES(?,?,?,?,?,?) ON CONFLICT(account_id,operation_id) DO NOTHING')
     .bind(accountId,input.operationId,input.fileId,input.action,input.expectedRevision,input.contentHash),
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
