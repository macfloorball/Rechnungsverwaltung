import {ApiError} from '../domain/protocol.js';
import {D1ImportEntities} from './d1-import-entities.js';
export class D1ImportGraph extends D1ImportEntities {
 async semanticProof(accountId,importId,revision){
  return this.database.prepare("SELECT e.*,c.attempt_id FROM cloud_import_entity_validations e JOIN cloud_import_validations c ON c.account_id=e.account_id AND c.import_id=e.import_id AND c.codec=e.codec AND c.session_revision=e.session_revision AND c.attempt_id=e.container_attempt_id JOIN cloud_import_sessions s ON s.account_id=c.account_id AND s.import_id=c.import_id AND s.revision=c.session_revision AND s.manifest_hash=c.manifest_hash AND s.state='active' JOIN cloud_accounts a ON a.id=s.account_id AND a.is_active=1 WHERE e.account_id=? AND e.import_id=? AND e.session_revision=? AND e.codec='ttc-import-v1' AND e.body_schema=1 AND e.payload_schema=1").bind(accountId,importId,revision).first();
 }
 async cachedGraph(accountId,importId,revision,proof){
  const row=await this.database.prepare("SELECT g.receipt_json FROM cloud_import_graph_validations g JOIN cloud_import_entity_validations e ON e.account_id=g.account_id AND e.import_id=g.import_id AND e.codec=g.codec AND e.session_revision=g.session_revision AND e.body_schema=g.body_schema AND e.payload_schema=g.payload_schema AND e.run_id=g.entity_run_id AND e.container_attempt_id=g.container_attempt_id JOIN cloud_import_validations c ON c.account_id=e.account_id AND c.import_id=e.import_id AND c.codec=e.codec AND c.session_revision=e.session_revision AND c.attempt_id=e.container_attempt_id JOIN cloud_import_sessions s ON s.account_id=c.account_id AND s.import_id=c.import_id AND s.state='active' AND s.revision=c.session_revision AND s.manifest_hash=c.manifest_hash WHERE g.account_id=? AND g.import_id=? AND g.session_revision=? AND g.container_attempt_id=? AND g.entity_run_id=? AND g.graph_schema=1").bind(accountId,importId,revision,proof.attempt_id,proof.run_id).first();return row?JSON.parse(row.receipt_json):null;
 }
 async node(accountId,importId,run,entry,envelope,localKey,localId,profileId,edges){
  try{
   const statements=[this.database.prepare('INSERT INTO cloud_import_graph_nodes(account_id,import_id,run_id,entry_index,entry_id,entity_id,entity_type,local_key,local_id,profile_id) VALUES(?,?,?,?,?,?,?,?,?,?)').bind(accountId,importId,run,entry.entry_index,entry.entry_id,envelope.entityId,envelope.entityType,localKey,localId,profileId)];
   for(const edge of edges)statements.push(this.database.prepare('INSERT INTO cloud_import_graph_edges(account_id,import_id,run_id,source_id,field,target_id,target_type,local_value) VALUES(?,?,?,?,?,?,?,?)').bind(accountId,importId,run,envelope.entityId,edge.field,edge.targetId,edge.targetType,edge.localValue));
   await this.database.batch(statements);
  }catch(error){if(/constraint|cloud_import_graph_/i.test(error.message))throw new ApiError(400,'invalid_import_graph_key');throw error;}
 }
 async finishGraph(accountId,importId,revision,proof,run,count){
  try{
   const results=await this.database.batch([
    this.database.prepare('INSERT INTO cloud_import_graph_validations(account_id,import_id,codec,graph_schema,body_schema,payload_schema,session_revision,container_attempt_id,entity_run_id,run_id,entity_count) VALUES(?,?,?,1,1,1,?,?,?,?,?) ON CONFLICT(account_id,import_id,codec,graph_schema,body_schema,payload_schema,session_revision) DO NOTHING').bind(accountId,importId,proof.codec,revision,proof.attempt_id,proof.run_id,run,count),
    this.database.prepare('SELECT receipt_json FROM cloud_import_graph_validations WHERE account_id=? AND import_id=? AND codec=? AND graph_schema=1 AND body_schema=1 AND payload_schema=1 AND session_revision=?').bind(accountId,importId,proof.codec,revision),
   ]);return JSON.parse(results[1].results[0].receipt_json);
  }catch(error){
   if(/cloud_import_graph_(reference|profile)/i.test(error.message))throw new ApiError(400,'invalid_import_graph');
   if(/constraint|cloud_import_graph_/i.test(error.message))throw new ApiError(409,'import_graph_conflict');throw error;
  }
 }
 async discardGraph(accountId,importId,run){
  await this.database.batch([
   this.database.prepare('DELETE FROM cloud_import_graph_edges WHERE account_id=? AND import_id=? AND run_id=? AND NOT EXISTS(SELECT 1 FROM cloud_import_graph_validations v WHERE v.account_id=? AND v.import_id=? AND v.run_id=?)').bind(accountId,importId,run,accountId,importId,run),
   this.database.prepare('DELETE FROM cloud_import_graph_nodes WHERE account_id=? AND import_id=? AND run_id=? AND NOT EXISTS(SELECT 1 FROM cloud_import_graph_validations v WHERE v.account_id=? AND v.import_id=? AND v.run_id=?)').bind(accountId,importId,run,accountId,importId,run),
  ]);
 }
}
