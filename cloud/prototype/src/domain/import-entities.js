import {createHash} from 'node:crypto';
import {exactKeys,fail,isUuid,validatePayload} from './protocol.js';
import {entitySchemas} from './entity-schema.js';
import {PacketReader} from './import-validation.js';
export const MAX_ENTITY_DECODE_BYTES=8*1024*1024;
// Current typed-row envelopes need no nested arrays and fewer than 100 keys
// per object. Technical parsing bounds are explicit, not snapshot-text limits.
export function rejectDuplicateEntityKeys(text,rejectDuplicates=true,budget={nodes:0}){
 let at=0;
 const whitespace=()=>{while(/\s/.test(text[at]??'')&&at<text.length)at++;};
 const string=(key=false)=>{
  if(text[at]!=='"')fail(400,'invalid_entity_json');const start=at++;
  while(at<text.length){if(key&&at-start>1024)fail(413,'entity_json_structure_limit_exceeded');const c=text[at++];
   if(c==='\\')at++;else if(c==='"'){if(!key)return;try{return JSON.parse(text.slice(start,at));}catch{fail(400,'invalid_entity_json');}}
  }fail(400,'invalid_entity_json');
 };
 function value(depth){
  if(depth>32||++budget.nodes>4096)fail(413,'entity_json_structure_limit_exceeded');whitespace();const c=text[at];
  if(c==='"'){string();return;}
  if(c==='{'||c==='['){
   const object=c==='{',end=object?'}':']',keys=new Set();let count=0;at++;whitespace();if(text[at]===end){at++;return;}
   while(true){
    if(++count>256)fail(413,'entity_json_structure_limit_exceeded');
    if(object){whitespace();const key=string(true);if(rejectDuplicates&&keys.has(key))fail(400,'duplicate_entity_json_key');keys.add(key);whitespace();if(text[at++]!==':')fail(400,'invalid_entity_json');}
    value(depth+1);whitespace();const separator=text[at++];if(separator===end)return;if(separator!==',')fail(400,'invalid_entity_json');
   }
  }
  while(at<text.length&&!/[\s,}\]]/.test(text[at]))at++;
 }
 value(0);whitespace();if(at!==text.length)fail(400,'invalid_entity_json');
}
export async function* readImportBodies(repository,accountId,importId,context,proof){
 const reader=new PacketReader(repository,accountId,importId,context.packet_count);let index=-1;
   while(true){
    const entry=await repository.nextEntry(accountId,importId,proof.attempt_id,index);if(!entry)break;index=entry.entry_index;
    const skip=entry.body_offset-reader.position;if(!Number.isSafeInteger(skip)||skip<0)fail(400,'invalid_container_proof');await reader.consume(skip,()=>{});
    const file=entry.entry_type==='file';if(!file&&entry.byte_length>MAX_ENTITY_DECODE_BYTES)fail(413,'entity_decode_limit_exceeded');
    const bytes=file?null:new Uint8Array(entry.byte_length),hash=createHash('sha256');let offset=0;
    await reader.consume(entry.byte_length,chunk=>{hash.update(chunk);if(bytes)bytes.set(chunk,offset);offset+=chunk.length;});
    if(hash.digest('hex')!==entry.sha256)fail(400,'container_entry_hash_mismatch');
    if(file){yield {entry,envelope:null};continue;}
    let envelope,text;try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}catch{fail(400,'invalid_entity_json');}
    const budget={nodes:0};rejectDuplicateEntityKeys(text,true,budget);
    try{envelope=JSON.parse(text);}catch{fail(400,'invalid_entity_json');}
    exactKeys(envelope,['bodySchema','payloadSchema','entityId','entityType','payload']);
    if(envelope.bodySchema!==1||envelope.payloadSchema!==1||!isUuid(envelope.entityId)||envelope.entityType!==entry.entry_type)fail(400,'invalid_entity_envelope');
    for(const field of ['invoice_snapshot_json','signature_json']){
     const scalar=envelope.payload?.row?.[field];
     if(scalar?.type==='text'&&typeof scalar.value==='string'&&scalar.value)rejectDuplicateEntityKeys(scalar.value,false,budget);
    }
    validatePayload(envelope.payload,entitySchemas[entry.entry_type]);
    yield {entry,envelope};
   }
}
export class ImportEntities {
 constructor(repository){this.repository=repository;}
 async validate(principal,importId,body){
  exactKeys(body,['expectedRevision']);if(!isUuid(importId)||!Number.isSafeInteger(body.expectedRevision)||body.expectedRevision<0)fail(400,'invalid_entity_validation');
  const accountId=principal.accountId,context=await this.repository.context(accountId,importId);
  if(context.state!=='active'||context.revision!==body.expectedRevision)fail(409,'import_not_validatable');
  const proof=await this.repository.proof(accountId,importId,body.expectedRevision);if(!proof)fail(409,'container_validation_required');
  const cached=await this.repository.cachedEntities(accountId,importId,body.expectedRevision,proof.attempt_id);if(cached)return cached;
  const run=crypto.randomUUID();let entityCount=0,fileCount=0;
  try{
   for await(const {entry,envelope} of readImportBodies(this.repository,accountId,importId,context,proof)){
    if(!envelope){fileCount++;continue;}
    await this.repository.checked(accountId,importId,run,entry,envelope);entityCount++;
   }
   return await this.repository.finishEntities(accountId,importId,body.expectedRevision,proof,run,entityCount,fileCount);
  }finally{await this.repository.discardEntities(accountId,importId,run).catch(()=>{});}
 }
}
