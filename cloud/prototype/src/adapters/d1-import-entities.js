import {ApiError} from '../domain/protocol.js';
import {D1ImportValidation} from './d1-import-validation.js';
export class D1ImportEntities extends D1ImportValidation {
 async proof(accountId,importId,revision){return this.database.prepare("SELECT v.* FROM cloud_import_validations v JOIN cloud_import_sessions s ON s.account_id=v.account_id AND s.import_id=v.import_id AND s.state='active' AND s.revision=v.session_revision AND s.manifest_hash=v.manifest_hash WHERE v.account_id=? AND v.import_id=? AND v.session_revision=? AND v.codec='ttc-import-v1'").bind(accountId,importId,revision).first();}
 async cachedEntities(accountId,importId,revision,attempt){
  const row=await this.database.prepare("SELECT e.receipt_json FROM cloud_import_entity_validations e JOIN cloud_import_validations v ON v.account_id=e.account_id AND v.import_id=e.import_id AND v.codec=e.codec AND v.session_revision=e.session_revision AND v.attempt_id=e.container_attempt_id JOIN cloud_import_sessions s ON s.account_id=v.account_id AND s.import_id=v.import_id AND s.state='active' AND s.revision=v.session_revision AND s.manifest_hash=v.manifest_hash WHERE e.account_id=? AND e.import_id=? AND e.session_revision=? AND e.container_attempt_id=? AND e.body_schema=1 AND e.payload_schema=1").bind(accountId,importId,revision,attempt).first();return row?JSON.parse(row.receipt_json):null;
 }
 async nextEntry(accountId,importId,attempt,index){return this.database.prepare('SELECT * FROM cloud_import_validation_entries WHERE account_id=? AND import_id=? AND attempt_id=? AND entry_index>? ORDER BY entry_index LIMIT 1').bind(accountId,importId,attempt,index).first();}
 async checked(accountId,importId,run,entry,envelope){
  try{await this.database.prepare('INSERT INTO cloud_import_entity_checks(account_id,import_id,run_id,entry_index,entry_id,entity_id,entity_type) VALUES(?,?,?,?,?,?,?)').bind(accountId,importId,run,entry.entry_index,entry.entry_id,envelope.entityId,envelope.entityType).run();}
  catch(error){if(/constraint/i.test(error.message))throw new ApiError(400,'duplicate_import_entity');throw error;}
 }
 async finishEntities(accountId,importId,revision,proof,run,entityCount,fileCount){
  try{
   const results=await this.database.batch([
    this.database.prepare('INSERT INTO cloud_import_entity_validations(account_id,import_id,codec,body_schema,payload_schema,session_revision,container_attempt_id,run_id,entity_count,file_count) VALUES(?,?,?,1,1,?,?,?,?,?) ON CONFLICT(account_id,import_id,codec,body_schema,payload_schema,session_revision) DO NOTHING').bind(accountId,importId,proof.codec,revision,proof.attempt_id,run,entityCount,fileCount),
    this.database.prepare('SELECT receipt_json FROM cloud_import_entity_validations WHERE account_id=? AND import_id=? AND codec=? AND body_schema=1 AND payload_schema=1 AND session_revision=?').bind(accountId,importId,proof.codec,revision),
   ]);return JSON.parse(results[1].results[0].receipt_json);
  }catch(error){if(/constraint|cloud_import_/i.test(error.message))throw new ApiError(409,'entity_validation_conflict');throw error;}
 }
 async discardEntities(accountId,importId,run){await this.database.prepare('DELETE FROM cloud_import_entity_checks WHERE account_id=? AND import_id=? AND run_id=? AND NOT EXISTS(SELECT 1 FROM cloud_import_entity_validations v WHERE v.account_id=? AND v.import_id=? AND v.run_id=?)').bind(accountId,importId,run,accountId,importId,run).run();}
}
