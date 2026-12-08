import {ApiError,fail} from '../domain/protocol.js';
function errorFor(error){
 if(/cloud_import_missing/.test(error.message))return new ApiError(404,'not_found');
 if(/cloud_import_account_inactive/.test(error.message))return new ApiError(403,'account_inactive');
 if(/cloud_import_|constraint/i.test(error.message))return new ApiError(409,'import_conflict');
 return new ApiError(503,'storage_unavailable');
}
export class D1Imports {
 constructor(database){this.database=database;}
 async start(accountId,input){
  try{
   const results=await this.database.batch([
    this.database.prepare('INSERT INTO cloud_import_sessions(account_id,import_id,manifest_hash,packet_count) VALUES(?,?,?,?) ON CONFLICT(account_id,import_id) DO NOTHING').bind(accountId,input.importId,input.manifestHash,input.packetCount),
    this.database.prepare('SELECT start_receipt FROM cloud_import_sessions WHERE account_id=? AND import_id=?').bind(accountId,input.importId),
   ]);return JSON.parse(results[1].results[0].start_receipt);
  }catch(error){throw errorFor(error);}
 }
 async packet(accountId,importId,index,hash,bytes){
  try{
   const results=await this.database.batch([
    this.database.prepare('INSERT INTO cloud_import_packets(account_id,import_id,packet_index,packet_hash,byte_count,payload) VALUES(?,?,?,?,?,?) ON CONFLICT(account_id,import_id,packet_index) DO NOTHING').bind(accountId,importId,index,hash,bytes.byteLength,bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)),
    this.database.prepare('SELECT receipt_json FROM cloud_import_packets WHERE account_id=? AND import_id=? AND packet_index=?').bind(accountId,importId,index),
   ]);return JSON.parse(results[1].results[0].receipt_json);
  }catch(error){throw errorFor(error);}
 }
 async status(accountId,importId){
  const row=await this.database.prepare('SELECT import_id,manifest_hash,packet_count,received_count,revision,state FROM cloud_import_sessions WHERE account_id=? AND import_id=?').bind(accountId,importId).first();
  if(!row)fail(404,'not_found');
  return{importId:row.import_id,manifestHash:row.manifest_hash,packetCount:row.packet_count,receivedCount:row.received_count,revision:row.revision,state:row.state};
 }
 async abort(accountId,input){
  try{
   const results=await this.database.batch([
    this.database.prepare('INSERT INTO cloud_import_aborts(account_id,operation_id,import_id,expected_revision,content_hash) VALUES(?,?,?,?,?) ON CONFLICT(account_id,operation_id) DO NOTHING').bind(accountId,input.operationId,input.importId,input.expectedRevision,input.contentHash),
    this.database.prepare('SELECT receipt_json FROM cloud_import_aborts WHERE account_id=? AND operation_id=?').bind(accountId,input.operationId),
   ]);return JSON.parse(results[1].results[0].receipt_json);
  }catch(error){throw errorFor(error);}
 }
}
