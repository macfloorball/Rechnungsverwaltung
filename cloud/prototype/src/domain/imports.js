import {boundedBody,canonical,exactKeys,fail,isUuid,MAX_GROUP_BYTES,sha256} from './protocol.js';
const hash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
export class Imports {
 constructor(repository){this.repository=repository;}
 async start(principal,body){
  exactKeys(body,['importId','manifestHash','packetCount']);
  if(!isUuid(body.importId)||!hash(body.manifestHash)||!Number.isSafeInteger(body.packetCount)||body.packetCount<1)fail(400,'invalid_import');
  return this.repository.start(principal.accountId,body);
 }
 async packet(principal,importId,index,request){
  if(!isUuid(importId)||!Number.isSafeInteger(index)||index<0)fail(400,'invalid_import_packet');
  if(request.headers.get('Content-Type')?.split(';')[0].trim()!=='application/octet-stream')fail(415,'binary_required');
  const supplied=request.headers.get('X-Packet-SHA256');if(!hash(supplied))fail(400,'invalid_packet_hash');
  const bytes=await boundedBody(request,MAX_GROUP_BYTES),actual=await sha256(bytes);
  if(actual!==supplied)fail(400,'packet_hash_mismatch');
  return this.repository.packet(principal.accountId,importId,index,actual,bytes);
 }
 async status(principal,importId){if(!isUuid(importId))fail(400,'invalid_import');return this.repository.status(principal.accountId,importId);}
 async abort(principal,importId,body){
  exactKeys(body,['operationId','expectedRevision']);
  if(!isUuid(importId)||!isUuid(body.operationId)||!Number.isSafeInteger(body.expectedRevision)||body.expectedRevision<0)fail(400,'invalid_import_abort');
  const input={importId,...body};return this.repository.abort(principal.accountId,{...input,contentHash:await sha256(new TextEncoder().encode(canonical(input)))});
 }
}
