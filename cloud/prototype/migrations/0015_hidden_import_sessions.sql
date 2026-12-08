-- Bounded, hidden staging only. No finish/publish/readiness transition exists.
CREATE TABLE cloud_import_sessions (
 account_id TEXT NOT NULL REFERENCES cloud_accounts(id),
 import_id TEXT NOT NULL,
 manifest_hash TEXT NOT NULL CHECK(length(manifest_hash)=64),
 packet_count INTEGER NOT NULL CHECK(packet_count>=1),
 received_count INTEGER NOT NULL DEFAULT 0 CHECK(received_count>=0 AND received_count<=packet_count),
 revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0),
 state TEXT NOT NULL DEFAULT 'active' CHECK(state IN('active','aborted')),
 start_receipt TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(start_receipt)),
 created_at INTEGER NOT NULL DEFAULT(unixepoch()*1000),
 updated_at INTEGER NOT NULL DEFAULT(unixepoch()*1000),
 PRIMARY KEY(account_id,import_id)
);
CREATE UNIQUE INDEX cloud_import_one_active ON cloud_import_sessions(account_id) WHERE state='active';
CREATE TABLE cloud_import_packets (
 account_id TEXT NOT NULL,
 import_id TEXT NOT NULL,
 packet_index INTEGER NOT NULL CHECK(packet_index>=0),
 packet_hash TEXT NOT NULL CHECK(length(packet_hash)=64),
 byte_count INTEGER NOT NULL CHECK(byte_count>=0 AND byte_count<=262144),
 payload BLOB NOT NULL CHECK(length(payload)=byte_count),
 receipt_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(receipt_json)),
 PRIMARY KEY(account_id,import_id,packet_index),
 FOREIGN KEY(account_id,import_id) REFERENCES cloud_import_sessions(account_id,import_id)
);
CREATE TABLE cloud_import_aborts (
 account_id TEXT NOT NULL,
 operation_id TEXT NOT NULL,
 import_id TEXT NOT NULL,
 expected_revision INTEGER NOT NULL,
 content_hash TEXT NOT NULL,
 receipt_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(receipt_json)),
 PRIMARY KEY(account_id,operation_id),
 FOREIGN KEY(account_id,import_id) REFERENCES cloud_import_sessions(account_id,import_id)
);
CREATE TRIGGER cloud_import_start_replay BEFORE INSERT ON cloud_import_sessions BEGIN
 SELECT RAISE(ABORT,'cloud_import_conflict') WHERE EXISTS(
  SELECT 1 FROM cloud_import_sessions WHERE account_id=NEW.account_id AND import_id=NEW.import_id
   AND (manifest_hash!=NEW.manifest_hash OR packet_count!=NEW.packet_count OR state!='active'));
END;
CREATE TRIGGER cloud_import_start_validate BEFORE INSERT ON cloud_import_sessions
WHEN NOT EXISTS(SELECT 1 FROM cloud_import_sessions WHERE account_id=NEW.account_id AND import_id=NEW.import_id)
BEGIN
 SELECT RAISE(ABORT,'cloud_import_account_inactive') WHERE NOT EXISTS(SELECT 1 FROM cloud_accounts WHERE id=NEW.account_id AND is_active=1);
 SELECT RAISE(ABORT,'cloud_import_not_empty') WHERE
  EXISTS(SELECT 1 FROM cloud_entities WHERE account_id=NEW.account_id)
  OR EXISTS(SELECT 1 FROM cloud_groups WHERE account_id=NEW.account_id)
  OR EXISTS(SELECT 1 FROM cloud_operations WHERE account_id=NEW.account_id)
  OR EXISTS(SELECT 1 FROM cloud_references WHERE account_id=NEW.account_id)
  OR EXISTS(SELECT 1 FROM cloud_heads WHERE account_id=NEW.account_id AND cursor>0)
  OR EXISTS(SELECT 1 FROM cloud_files WHERE account_id=NEW.account_id)
  OR EXISTS(SELECT 1 FROM cloud_file_assets WHERE account_id=NEW.account_id AND binding_state='bound');
END;
CREATE TRIGGER cloud_import_start_apply AFTER INSERT ON cloud_import_sessions BEGIN
 UPDATE cloud_import_sessions SET start_receipt=json_object('importId',NEW.import_id,'manifestHash',NEW.manifest_hash,
  'packetCount',NEW.packet_count,'receivedCount',0,'revision',0,'state','active')
 WHERE account_id=NEW.account_id AND import_id=NEW.import_id;
END;
CREATE TRIGGER cloud_import_identity BEFORE UPDATE ON cloud_import_sessions
WHEN NEW.account_id IS NOT OLD.account_id OR NEW.import_id IS NOT OLD.import_id
 OR NEW.manifest_hash IS NOT OLD.manifest_hash OR NEW.packet_count IS NOT OLD.packet_count
 OR (OLD.state='aborted' AND NEW.state!='aborted')
BEGIN SELECT RAISE(ABORT,'cloud_import_identity'); END;
CREATE TRIGGER cloud_import_sync_exclusion BEFORE INSERT ON cloud_groups
WHEN NOT EXISTS(SELECT 1 FROM cloud_groups WHERE account_id=NEW.account_id AND group_id=NEW.group_id)
 AND EXISTS(SELECT 1 FROM cloud_import_sessions WHERE account_id=NEW.account_id AND state='active')
BEGIN SELECT RAISE(ABORT,'cloud_import_in_progress'); END;
CREATE TRIGGER cloud_import_packet_validate BEFORE INSERT ON cloud_import_packets BEGIN
 SELECT RAISE(ABORT,'cloud_import_missing') WHERE NOT EXISTS(SELECT 1 FROM cloud_import_sessions WHERE account_id=NEW.account_id AND import_id=NEW.import_id);
 SELECT RAISE(ABORT,'cloud_import_conflict') WHERE NOT EXISTS(
  SELECT 1 FROM cloud_import_sessions s JOIN cloud_accounts a ON a.id=s.account_id AND a.is_active=1
  WHERE s.account_id=NEW.account_id AND s.import_id=NEW.import_id AND s.state='active' AND NEW.packet_index<s.packet_count);
 SELECT RAISE(ABORT,'cloud_import_packet_conflict') WHERE EXISTS(
  SELECT 1 FROM cloud_import_packets WHERE account_id=NEW.account_id AND import_id=NEW.import_id AND packet_index=NEW.packet_index
   AND (packet_hash!=NEW.packet_hash OR byte_count!=NEW.byte_count OR payload IS NOT NEW.payload));
END;
CREATE TRIGGER cloud_import_packet_apply AFTER INSERT ON cloud_import_packets BEGIN
 UPDATE cloud_import_sessions SET received_count=received_count+1,revision=revision+1,updated_at=unixepoch()*1000
 WHERE account_id=NEW.account_id AND import_id=NEW.import_id;
 UPDATE cloud_import_packets SET receipt_json=(SELECT json_object('importId',NEW.import_id,
  'packetIndex',NEW.packet_index,'packetHash',NEW.packet_hash,'byteCount',NEW.byte_count,'revision',revision)
  FROM cloud_import_sessions WHERE account_id=NEW.account_id AND import_id=NEW.import_id)
 WHERE account_id=NEW.account_id AND import_id=NEW.import_id AND packet_index=NEW.packet_index;
END;
CREATE TRIGGER cloud_import_packet_identity BEFORE UPDATE ON cloud_import_packets
WHEN NEW.account_id IS NOT OLD.account_id OR NEW.import_id IS NOT OLD.import_id
 OR NEW.packet_index IS NOT OLD.packet_index OR NEW.packet_hash IS NOT OLD.packet_hash
 OR NEW.byte_count IS NOT OLD.byte_count OR NEW.payload IS NOT OLD.payload
BEGIN SELECT RAISE(ABORT,'cloud_import_packet_immutable'); END;
CREATE TRIGGER cloud_import_abort_replay BEFORE INSERT ON cloud_import_aborts BEGIN
 SELECT RAISE(ABORT,'cloud_import_conflict') WHERE EXISTS(
  SELECT 1 FROM cloud_import_aborts WHERE account_id=NEW.account_id AND operation_id=NEW.operation_id AND content_hash!=NEW.content_hash);
END;
CREATE TRIGGER cloud_import_abort_validate BEFORE INSERT ON cloud_import_aborts
WHEN NOT EXISTS(SELECT 1 FROM cloud_import_aborts WHERE account_id=NEW.account_id AND operation_id=NEW.operation_id)
BEGIN
 SELECT RAISE(ABORT,'cloud_import_missing') WHERE NOT EXISTS(SELECT 1 FROM cloud_import_sessions WHERE account_id=NEW.account_id AND import_id=NEW.import_id);
 SELECT RAISE(ABORT,'cloud_import_conflict') WHERE NOT EXISTS(
  SELECT 1 FROM cloud_import_sessions s JOIN cloud_accounts a ON a.id=s.account_id AND a.is_active=1
  WHERE s.account_id=NEW.account_id AND s.import_id=NEW.import_id AND s.state='active' AND s.revision=NEW.expected_revision);
END;
CREATE TRIGGER cloud_import_abort_apply AFTER INSERT ON cloud_import_aborts BEGIN
 UPDATE cloud_import_sessions SET state='aborted',revision=revision+1,updated_at=unixepoch()*1000
 WHERE account_id=NEW.account_id AND import_id=NEW.import_id;
 UPDATE cloud_import_aborts SET receipt_json=(SELECT json_object('importId',NEW.import_id,
  'operationId',NEW.operation_id,'state',state,'revision',revision,'receivedCount',received_count)
  FROM cloud_import_sessions WHERE account_id=NEW.account_id AND import_id=NEW.import_id)
 WHERE account_id=NEW.account_id AND operation_id=NEW.operation_id;
END;
