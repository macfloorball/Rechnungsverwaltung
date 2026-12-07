import {ApiError} from '../domain/protocol.js';
export class D1GenerationRotation {
 constructor(database){this.database=database;}
 async prepare(accountId,input){
  const generationId=crypto.randomUUID(),key=`${accountId}/${crypto.randomUUID()}`;
  try{
   const results=await this.database.batch([
    this.database.prepare('INSERT INTO cloud_file_generation_rotations(account_id,operation_id,blob_id,expected_generation_id,new_generation_id,new_object_key,content_hash) VALUES(?,?,?,?,?,?,?) ON CONFLICT(account_id,operation_id) DO NOTHING')
     .bind(accountId,input.operationId,input.blobId,input.expectedGenerationId,generationId,key,input.contentHash),
    this.database.prepare('SELECT receipt_json FROM cloud_file_generation_rotations WHERE account_id=? AND operation_id=?').bind(accountId,input.operationId),
   ]);
   return JSON.parse(results[1].results[0].receipt_json);
  }catch(error){
   if(/cloud_rotation_missing/.test(error.message))throw new ApiError(404,'not_found');
   if(/cloud_rotation_account_inactive/.test(error.message))throw new ApiError(403,'account_inactive');
   if(/cloud_rotation_|cloud_generation_|constraint/i.test(error.message))throw new ApiError(409,'generation_rotation_conflict');
   throw new ApiError(503,'storage_unavailable');
  }
 }
}
