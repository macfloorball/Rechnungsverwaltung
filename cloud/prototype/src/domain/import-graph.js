import {canonical,exactKeys,fail,isUuid} from './protocol.js';
import {entitySchemas} from './entity-schema.js';
import {readImportBodies} from './import-entities.js';
// Matches backend.sync_journal.ENTITY_KEYS and schema-v16's ordered PKs.
// The inventory parity test prevents silent drift across the two runtimes.
export const ENTITY_KEYS={
 organizations:['id'],activity_types:['id'],weekly_plan:['id'],trainings:['id'],invoices:['id'],invoice_items:['id'],
 weekly_plan_months:['organization_id','month_start'],invoice_counters:['organization_id','year'],
 invoice_number_retired:['organization_id','year','serial'],invoice_number_legacy_floors:['organization_id'],
};
export class ImportGraph {
 constructor(repository){this.repository=repository;}
 async validate(principal,importId,body){
  exactKeys(body,['expectedRevision']);if(!isUuid(importId)||!Number.isSafeInteger(body.expectedRevision)||body.expectedRevision<0)fail(400,'invalid_graph_validation');
  const accountId=principal.accountId,context=await this.repository.context(accountId,importId);
  if(context.state!=='active'||context.revision!==body.expectedRevision)fail(409,'import_not_validatable');
  const proof=await this.repository.semanticProof(accountId,importId,body.expectedRevision);if(!proof)fail(409,'entity_validation_required');
  const cached=await this.repository.cachedGraph(accountId,importId,body.expectedRevision,proof);if(cached)return cached;
  const run=crypto.randomUUID();let count=0;
  try{
   for await(const{entry,envelope}of readImportBodies(this.repository,accountId,importId,context,proof)){
    if(!envelope)continue;
    const{row,references}=envelope.payload,keys=ENTITY_KEYS[envelope.entityType];if(!keys)fail(400,'unsupported_entity_key');
    const localKey=canonical(keys.map(key=>row[key].value));
    const profileId=envelope.entityType==='organizations'?envelope.entityId:references.organization_id??null;
    // At most the fixed schema's few references; never a container-sized list.
    const edges=Object.entries(entitySchemas[envelope.entityType].references).filter(([field])=>references[field]!==null)
     .map(([field,targetType])=>({field,targetType,targetId:references[field],localValue:row[field].value}));
    await this.repository.node(accountId,importId,run,entry,envelope,localKey,row.id?.value??null,profileId,edges);count++;
   }
   return await this.repository.finishGraph(accountId,importId,body.expectedRevision,proof,run,count);
  }finally{await this.repository.discardGraph(accountId,importId,run).catch(()=>{});}
 }
}
