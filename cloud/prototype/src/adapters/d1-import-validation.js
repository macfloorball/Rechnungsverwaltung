import {ApiError,fail} from '../domain/protocol.js';
export class D1ImportValidation {
 constructor(database){this.database=database;}
 async context(accountId,importId){
  const row=await this.database.prepare('SELECT * FROM cloud_import_sessions WHERE account_id=? AND import_id=?').bind(accountId,importId).first();
  if(!row)fail(404,'not_found');return row;
 }
 async cached(accountId,importId,revision,codec){
  const row=await this.database.prepare("SELECT v.receipt_json FROM cloud_import_validations v JOIN cloud_import_sessions s ON s.account_id=v.account_id AND s.import_id=v.import_id AND s.revision=v.session_revision AND s.manifest_hash=v.manifest_hash AND s.state='active' WHERE v.account_id=? AND v.import_id=? AND v.session_revision=? AND v.codec=?").bind(accountId,importId,revision,codec).first();
  return row?JSON.parse(row.receipt_json):null;
 }
 async packet(accountId,importId,index){return this.database.prepare('SELECT payload,packet_hash,byte_count FROM cloud_import_packets WHERE account_id=? AND import_id=? AND packet_index=?').bind(accountId,importId,index).first();}
 async entry(accountId,importId,attemptId,index,descriptor,offset){
  try{await this.database.prepare('INSERT INTO cloud_import_validation_entries(account_id,import_id,attempt_id,entry_index,entry_id,entry_type,byte_length,sha256,body_offset) VALUES(?,?,?,?,?,?,?,?,?)')
   .bind(accountId,importId,attemptId,index,descriptor.entryId,descriptor.entryType,descriptor.byteLength,descriptor.sha256,offset).run();}
  catch(error){if(/constraint|cloud_import_/i.test(error.message))throw new ApiError(400,'invalid_container_entry');throw error;}
 }
 async finish(accountId,importId,revision,codec,manifestHash,attemptId,header){
  try{
   const results=await this.database.batch([
    this.database.prepare('INSERT INTO cloud_import_validations(account_id,import_id,codec,session_revision,manifest_hash,entry_count,total_bytes,attempt_id) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(account_id,import_id,codec,session_revision) DO NOTHING')
     .bind(accountId,importId,codec,revision,manifestHash,header.entryCount,header.totalBytes,attemptId),
    this.database.prepare('SELECT receipt_json FROM cloud_import_validations WHERE account_id=? AND import_id=? AND codec=? AND session_revision=?').bind(accountId,importId,codec,revision),
   ]);return JSON.parse(results[1].results[0].receipt_json);
  }catch(error){if(/constraint|cloud_import_/i.test(error.message))throw new ApiError(409,'import_validation_conflict');throw error;}
 }
 async discardUncommitted(accountId,importId,attemptId){
  await this.database.prepare('DELETE FROM cloud_import_validation_entries WHERE account_id=? AND import_id=? AND attempt_id=? AND NOT EXISTS(SELECT 1 FROM cloud_import_validations v WHERE v.account_id=? AND v.import_id=? AND v.attempt_id=?)').bind(accountId,importId,attemptId,accountId,importId,attemptId).run();
 }
}
