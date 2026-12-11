import {createHash} from 'node:crypto';
import {canonical,exactKeys,fail,isUuid,MAX_GROUP_BYTES} from './protocol.js';
import {entitySchemas} from './entity-schema.js';
export const IMPORT_CODEC='ttc-import-v1';
const magic=new TextEncoder().encode('TTCI1\n'),lineLimit=1024;
const integer=value=>Number.isSafeInteger(value)&&value>=0;
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');

export class PacketReader {
 constructor(repository,accountId,importId,count){Object.assign(this,{repository,accountId,importId,count});this.index=0;this.bytes=new Uint8Array();this.offset=0;this.position=0;}
 async available(){
  while(this.offset===this.bytes.length&&this.index<this.count){
   const row=await this.repository.packet(this.accountId,this.importId,this.index++);if(!row)fail(409,'import_packets_incomplete');
   const bytes=row.payload instanceof ArrayBuffer?new Uint8Array(row.payload):Uint8Array.from(row.payload);
   if(bytes.length>MAX_GROUP_BYTES||bytes.length!==row.byte_count||digest(bytes)!==row.packet_hash)fail(400,'invalid_stored_packet');
   this.bytes=bytes;this.offset=0;
  }
  return this.offset<this.bytes.length;
 }
 advance(n){this.offset+=n;this.position+=n;if(!integer(this.position))fail(400,'container_length_overflow');}
 async byte(){if(!await this.available())return null;const value=this.bytes[this.offset];this.advance(1);return value;}
 async consume(n,accept){
  while(n>0){if(!await this.available())fail(400,'truncated_container');const size=Math.min(n,this.bytes.length-this.offset);accept(this.bytes.subarray(this.offset,this.offset+size));this.advance(size);n-=size;}
 }
 async line(){
  const values=[];while(values.length<lineLimit){const value=await this.byte();if(value===null)fail(400,'truncated_container');values.push(value);if(value===10)return Uint8Array.from(values);}
  fail(400,'container_metadata_too_long');
 }
}
function metadata(bytes){
 let text,value;try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,-1));value=JSON.parse(text);}catch{fail(400,'invalid_container_metadata');}
 if(canonical(value)!==text)fail(400,'noncanonical_container_metadata');return value;
}
export class ImportValidation {
 constructor(repository){this.repository=repository;}
 async validate(principal,importId,body){
  exactKeys(body,['expectedRevision']);if(!isUuid(importId)||!integer(body.expectedRevision))fail(400,'invalid_import_validation');
  const accountId=principal.accountId,context=await this.repository.context(accountId,importId);
  if(context.state!=='active'||context.revision!==body.expectedRevision||context.received_count!==context.packet_count)fail(409,'import_not_validatable');
  const cached=await this.repository.cached(accountId,importId,body.expectedRevision,IMPORT_CODEC);if(cached)return cached;
  const attempt=crypto.randomUUID(),reader=new PacketReader(this.repository,accountId,importId,context.packet_count),manifest=createHash('sha256');
  try{
   for(const expected of magic){if(await reader.byte()!==expected)fail(400,'invalid_container_magic');}manifest.update(magic);
   const headerBytes=await reader.line(),header=metadata(headerBytes);exactKeys(header,['codec','entryCount','totalBytes']);
   if(header.codec!==IMPORT_CODEC||!integer(header.entryCount)||!integer(header.totalBytes))fail(400,'invalid_container_header');manifest.update(headerBytes);
   let total=0;
   for(let index=0;index<header.entryCount;index++){
    const descriptorBytes=await reader.line(),descriptor=metadata(descriptorBytes);exactKeys(descriptor,['entryId','entryType','byteLength','sha256']);
    if(!isUuid(descriptor.entryId)||typeof descriptor.entryType!=='string'||!(Object.hasOwn(entitySchemas,descriptor.entryType)||descriptor.entryType==='file')
     ||!integer(descriptor.byteLength)||typeof descriptor.sha256!=='string'||!/^[a-f0-9]{64}$/.test(descriptor.sha256))fail(400,'invalid_container_entry');
    total+=descriptor.byteLength;if(!integer(total)||total>header.totalBytes)fail(400,'container_length_mismatch');
    manifest.update(descriptorBytes);const offset=reader.position,hash=createHash('sha256');await reader.consume(descriptor.byteLength,chunk=>hash.update(chunk));
    if(hash.digest('hex')!==descriptor.sha256)fail(400,'container_entry_hash_mismatch');
    if(await reader.byte()!==10)fail(400,'invalid_container_separator');
    await this.repository.entry(accountId,importId,attempt,index,descriptor,offset);
   }
   if(total!==header.totalBytes)fail(400,'container_length_mismatch');if(await reader.byte()!==null)fail(400,'container_trailing_bytes');
   const manifestHash=manifest.digest('hex');if(manifestHash!==context.manifest_hash)fail(400,'container_manifest_hash_mismatch');
   return await this.repository.finish(accountId,importId,body.expectedRevision,IMPORT_CODEC,manifestHash,attempt,header);
  }finally{await this.repository.discardUncommitted(accountId,importId,attempt).catch(()=>{});}
 }
}
