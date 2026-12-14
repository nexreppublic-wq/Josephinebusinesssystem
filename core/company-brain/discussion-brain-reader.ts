import {createHash} from 'node:crypto';
import type {ApplicationDatabase} from '../../database/database.js';
import {PortableCompanyBrainRoleProjectionService,type PortableCompanyBrainRoleProjectionSet,type PortableCompanyBrainProjectionRole} from './projection/portable-company-brain-role-projection.service.js';
import {boundedDiscussionBrain} from '../collaboration/bounded-discussion-context.js';
import type {DiscussionBrainDemand} from './discussion-brain-demand.js';

type Head={companyId:string;versionId:string;packageId:string;packageDigest:string;brainDigest:string;activationId:string;selectedAt:string|Date;fingerprint:string|null;enabled:Record<string,boolean>};
// Database object is the workspace isolation boundary. One revision per DB;
// never disk cache, TTL, a cross-workspace singleton, or cached provider replies.
const snapshots=new WeakMap<ApplicationDatabase,{key:string;value:Promise<PortableCompanyBrainRoleProjectionSet>}>();
const key=(h:Head)=>createHash('sha256').update(JSON.stringify(h)).digest('hex');
export class DiscussionBrainReader {
  constructor(readonly db:ApplicationDatabase){}
  async head(integrity=true):Promise<Head>{
    // Answers/content are NOT returned. The DB hashes immutable source bytes
    // too, so edits with unchanged IDs/digests cannot hit a validated cache.
    const rows=(await this.db.query<Head>(`SELECT b.id::text AS "companyId",v.id::text AS "versionId",i.package_id::text AS "packageId",
      i.package_digest AS "packageDigest",a.brain_digest AS "brainDigest",a.id::text AS "activationId",
      i.source_snapshot->'enabledEmployees' AS enabled,
      ${integrity?"encode(sha256(convert_to(jsonb_build_array(v.content,i.source_snapshot,i.findings,v.checksum_sha256,a.package_digest,a.resulting_active_version_id)::text,'UTF8')),'hex')":"NULL::text"} AS fingerprint,
      COALESCE((SELECT max(r.restored_at) FROM portable_company_brain_restorations r WHERE r.workspace_id=w.id AND r.resulting_active_version_id=v.id),a.activated_at) AS "selectedAt"
      FROM company_brain_versions v JOIN company_brains b ON b.id=v.company_brain_id
      JOIN portable_company_brain_imports i ON i.company_brain_version_id=v.id
      JOIN portable_company_brain_activations a ON a.brain_version_id=v.id
      JOIN meta_workspaces w ON w.id=a.workspace_id AND w.deployment_default=true
      WHERE v.status='ACTIVE' AND i.package_digest=a.package_digest AND v.id=a.resulting_active_version_id
      ORDER BY "selectedAt" DESC,v.id LIMIT 2`)).rows;
    if(!rows[0])throw new Error('ACTIVE_COMPANY_BRAIN_REQUIRED');
    if(rows[1]&&new Date(rows[0].selectedAt).getTime()===new Date(rows[1].selectedAt).getTime())throw new Error('ACTIVE_WORKSPACE_BINDING_AMBIGUOUS');
    return rows[0];
  }
  async assertCurrent(expected:Head){if(key(await this.head(expected.fingerprint!==null))!==key(expected))throw new Error('DISCUSSION_BRAIN_CHANGED_RETRY_REQUIRED');}
  /** `contextHint` (Owner WhatsApp playbook stages) only widens fact selection; it never authorizes an answer. */
  async read(role:PortableCompanyBrainProjectionRole,demand:DiscussionBrainDemand,message:string,contextHint?:string){
    const head=await this.head(demand.scope==='COMPANY');
    if(head.enabled?.[role]!==true)throw new Error('EMPLOYEE_NOT_ENABLED_BY_ACTIVE_COMPANY_BRAIN');
    if(demand.scope==='GENERAL')return {head,brain:null,cache:'NOT_READ' as const,fullIntegrityReads:0,selectedModules:[] as string[],baselineBytes:0,
      answerabilitySourceRefs:[] as string[]};
    const fingerprint=key(head);let cached=snapshots.get(this.db),fullIntegrityReads=0;
    if(!cached||cached.key!==fingerprint){
      fullIntegrityReads=1;
      const value=new PortableCompanyBrainRoleProjectionService(this.db).project(head.companyId);
      cached={key:fingerprint,value};snapshots.set(this.db,cached);
      // Rejection never authorizes a later request; retain no rejected cache.
      void value.catch(()=>{if(snapshots.get(this.db)?.value===value)snapshots.delete(this.db);});
    }
    const projection=structuredClone((await cached.value)[role]);await this.assertCurrent(head);
    if(projection.binding.activeBrainVersionId!==head.versionId||projection.binding.packageDigest!==head.packageDigest||projection.binding.activeBrainDigest!==head.brainDigest||projection.authorityEvidence.enabledEmployeePackageIntent!==true)throw new Error('DISCUSSION_BRAIN_BINDING_CONFLICT');
    // Permissions, claims and the current employee's role rules are a separate,
    // complete safety layer. They never compete with the 12 KB business-fact
    // allowance and are never silently omitted.
    const roleSafetyModule={marketing:'emp_marketing',brand:'emp_brand',ads:'emp_ads',sales:'emp_sales'} as const;
    const modules=new Set([...demand.modules,'permissions','claims',roleSafetyModule[role]]);
    const scoped={...projection,knowledge:projection.knowledge.filter(k=>modules.has(k.source.moduleId)),restrictedBoundaries:projection.restrictedBoundaries.filter(k=>modules.has(k.source.moduleId))};
    const bounded=boundedDiscussionBrain(scoped,message,contextHint);
    const {answerabilitySourceRefs,...brain}=bounded;
    return {head,brain,cache:fullIntegrityReads?'VERIFIED_COLD' as const:'VERIFIED_REVISION_HIT' as const,fullIntegrityReads,
      selectedModules:[...new Set([...brain.knowledge,...brain.safetyGuardrails].map(k=>k.source.moduleId))].sort(),baselineBytes:Buffer.byteLength(JSON.stringify(projection)),
      answerabilitySourceRefs};
  }
}
