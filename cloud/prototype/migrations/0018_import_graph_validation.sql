-- Derived metadata only. Payload and snapshot bytes stay in immutable packets.
CREATE TABLE cloud_import_graph_nodes (
 account_id TEXT NOT NULL,
 import_id TEXT NOT NULL,
 run_id TEXT NOT NULL,
 entry_index INTEGER NOT NULL,
 entry_id TEXT NOT NULL,
 entity_id TEXT NOT NULL,
 entity_type TEXT NOT NULL,
 local_key TEXT NOT NULL CHECK(json_valid(local_key)),
 local_id INTEGER,
 profile_id TEXT NOT NULL,
 PRIMARY KEY(account_id,import_id,run_id,entity_id),
 UNIQUE(account_id,import_id,run_id,entry_index),
 UNIQUE(account_id,import_id,run_id,entity_type,local_key),
 FOREIGN KEY(account_id,import_id) REFERENCES cloud_import_sessions(account_id,import_id)
);
CREATE TABLE cloud_import_graph_edges (
 account_id TEXT NOT NULL,
 import_id TEXT NOT NULL,
 run_id TEXT NOT NULL,
 source_id TEXT NOT NULL,
 field TEXT NOT NULL,
 target_id TEXT NOT NULL,
 target_type TEXT NOT NULL,
 local_value INTEGER NOT NULL,
 PRIMARY KEY(account_id,import_id,run_id,source_id,field),
 FOREIGN KEY(account_id,import_id,run_id,source_id) REFERENCES cloud_import_graph_nodes(account_id,import_id,run_id,entity_id)
);
CREATE TABLE cloud_import_graph_validations (
 account_id TEXT NOT NULL,
 import_id TEXT NOT NULL,
 codec TEXT NOT NULL CHECK(codec='ttc-import-v1'),
 graph_schema INTEGER NOT NULL CHECK(graph_schema=1),
 body_schema INTEGER NOT NULL CHECK(body_schema=1),
 payload_schema INTEGER NOT NULL CHECK(payload_schema=1),
 session_revision INTEGER NOT NULL,
 container_attempt_id TEXT NOT NULL,
 entity_run_id TEXT NOT NULL,
 run_id TEXT NOT NULL,
 entity_count INTEGER NOT NULL CHECK(entity_count>=0),
 receipt_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(receipt_json)),
 PRIMARY KEY(account_id,import_id,codec,graph_schema,body_schema,payload_schema,session_revision),
 FOREIGN KEY(account_id,import_id) REFERENCES cloud_import_sessions(account_id,import_id)
);
CREATE TRIGGER cloud_import_graph_cas BEFORE INSERT ON cloud_import_graph_validations BEGIN
 SELECT RAISE(ABORT,'cloud_import_graph_conflict') WHERE NOT EXISTS(
  SELECT 1 FROM cloud_import_sessions s JOIN cloud_accounts a ON a.id=s.account_id AND a.is_active=1
  JOIN cloud_import_validations c ON c.account_id=s.account_id AND c.import_id=s.import_id
   AND c.session_revision=s.revision AND c.manifest_hash=s.manifest_hash
  JOIN cloud_import_entity_validations e ON e.account_id=c.account_id AND e.import_id=c.import_id
   AND e.session_revision=c.session_revision AND e.codec=c.codec AND e.container_attempt_id=c.attempt_id
  WHERE s.account_id=NEW.account_id AND s.import_id=NEW.import_id AND s.state='active'
   AND s.revision=NEW.session_revision AND c.codec=NEW.codec AND c.attempt_id=NEW.container_attempt_id
   AND e.run_id=NEW.entity_run_id AND e.body_schema=NEW.body_schema AND e.payload_schema=NEW.payload_schema
   AND e.entity_count=NEW.entity_count);
END;
CREATE TRIGGER cloud_import_graph_validate BEFORE INSERT ON cloud_import_graph_validations
WHEN NOT EXISTS(SELECT 1 FROM cloud_import_graph_validations WHERE account_id=NEW.account_id AND import_id=NEW.import_id AND codec=NEW.codec AND graph_schema=NEW.graph_schema AND body_schema=NEW.body_schema AND payload_schema=NEW.payload_schema AND session_revision=NEW.session_revision)
BEGIN
 SELECT RAISE(ABORT,'cloud_import_graph_coverage') WHERE
  (SELECT count(*) FROM cloud_import_graph_nodes WHERE account_id=NEW.account_id AND import_id=NEW.import_id AND run_id=NEW.run_id)!=NEW.entity_count
  OR EXISTS(SELECT 1 FROM cloud_import_graph_nodes n WHERE n.account_id=NEW.account_id AND n.import_id=NEW.import_id AND n.run_id=NEW.run_id
   AND NOT EXISTS(SELECT 1 FROM cloud_import_entity_checks e WHERE e.account_id=n.account_id AND e.import_id=n.import_id AND e.run_id=NEW.entity_run_id
    AND e.entry_index=n.entry_index AND e.entry_id=n.entry_id AND e.entity_id=n.entity_id AND e.entity_type=n.entity_type));
 -- No edge depends on packet order or on entities in another import/account.
 SELECT RAISE(ABORT,'cloud_import_graph_reference') WHERE EXISTS(
  SELECT 1 FROM cloud_import_graph_edges r WHERE r.account_id=NEW.account_id AND r.import_id=NEW.import_id AND r.run_id=NEW.run_id
   AND NOT EXISTS(SELECT 1 FROM cloud_import_graph_nodes t WHERE t.account_id=r.account_id AND t.import_id=r.import_id AND t.run_id=r.run_id
    AND t.entity_id=r.target_id AND t.entity_type=r.target_type AND t.local_id=r.local_value));
 SELECT RAISE(ABORT,'cloud_import_graph_profile') WHERE EXISTS(
  SELECT 1 FROM cloud_import_graph_edges r JOIN cloud_import_graph_nodes s
   ON s.account_id=r.account_id AND s.import_id=r.import_id AND s.run_id=r.run_id AND s.entity_id=r.source_id
  JOIN cloud_import_graph_nodes t ON t.account_id=r.account_id AND t.import_id=r.import_id AND t.run_id=r.run_id AND t.entity_id=r.target_id
  WHERE r.account_id=NEW.account_id AND r.import_id=NEW.import_id AND r.run_id=NEW.run_id
   AND s.profile_id IS NOT NULL AND t.profile_id IS NOT NULL AND s.profile_id!=t.profile_id);
END;
CREATE TRIGGER cloud_import_graph_receipt AFTER INSERT ON cloud_import_graph_validations BEGIN
 UPDATE cloud_import_graph_validations SET receipt_json=json_object('importId',NEW.import_id,'codec',NEW.codec,
  'graphSchema',NEW.graph_schema,'bodySchema',NEW.body_schema,'payloadSchema',NEW.payload_schema,
  'sessionRevision',NEW.session_revision,'entityCount',NEW.entity_count,'localKeys','valid','referenceGraph','valid',
  'businessUniqueness','not_checked','fileSemantics','not_checked')
 WHERE account_id=NEW.account_id AND import_id=NEW.import_id AND codec=NEW.codec AND graph_schema=NEW.graph_schema
  AND body_schema=NEW.body_schema AND payload_schema=NEW.payload_schema AND session_revision=NEW.session_revision;
END;
CREATE TRIGGER cloud_import_graph_identity BEFORE UPDATE ON cloud_import_graph_validations
WHEN NEW.account_id IS NOT OLD.account_id OR NEW.import_id IS NOT OLD.import_id OR NEW.codec IS NOT OLD.codec
 OR NEW.graph_schema IS NOT OLD.graph_schema OR NEW.body_schema IS NOT OLD.body_schema OR NEW.payload_schema IS NOT OLD.payload_schema
 OR NEW.session_revision IS NOT OLD.session_revision OR NEW.container_attempt_id IS NOT OLD.container_attempt_id
 OR NEW.entity_run_id IS NOT OLD.entity_run_id OR NEW.run_id IS NOT OLD.run_id OR NEW.entity_count IS NOT OLD.entity_count
BEGIN SELECT RAISE(ABORT,'cloud_import_graph_immutable'); END;
CREATE TRIGGER cloud_import_graph_node_immutable BEFORE UPDATE ON cloud_import_graph_nodes
BEGIN SELECT RAISE(ABORT,'cloud_import_graph_immutable'); END;
CREATE TRIGGER cloud_import_graph_edge_immutable BEFORE UPDATE ON cloud_import_graph_edges
BEGIN SELECT RAISE(ABORT,'cloud_import_graph_immutable'); END;
CREATE TRIGGER cloud_import_graph_node_retained BEFORE DELETE ON cloud_import_graph_nodes
WHEN EXISTS(SELECT 1 FROM cloud_import_graph_validations v WHERE v.account_id=OLD.account_id AND v.import_id=OLD.import_id AND v.run_id=OLD.run_id)
BEGIN SELECT RAISE(ABORT,'cloud_import_graph_immutable'); END;
CREATE TRIGGER cloud_import_graph_edge_retained BEFORE DELETE ON cloud_import_graph_edges
WHEN EXISTS(SELECT 1 FROM cloud_import_graph_validations v WHERE v.account_id=OLD.account_id AND v.import_id=OLD.import_id AND v.run_id=OLD.run_id)
BEGIN SELECT RAISE(ABORT,'cloud_import_graph_immutable'); END;
