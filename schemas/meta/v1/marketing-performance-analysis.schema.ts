import {z} from 'zod';
import {MetaIdSchema} from './meta.schema.js';

const EvidenceReferenceSchema=z.object({entityLevel:z.enum(['account','campaign','adset','ad']),entityId:MetaIdSchema,metric:z.string().max(80),value:z.number().finite().nonnegative().nullable(),provenance:z.enum(['META_RAW','DERIVED','UNAVAILABLE'])}).strict();
const FindingSchema=z.object({title:z.string().min(1).max(180),explanation:z.string().min(1).max(1200),evidence:z.array(EvidenceReferenceSchema).max(12)}).strict();
const ComparisonSchema=z.object({peerGroup:z.string().min(1).max(180),entityIds:z.array(MetaIdSchema).min(2).max(30),explanation:z.string().min(1).max(1200)}).strict();
const RecommendationSchema=z.object({category:z.enum(['SCALE_CANDIDATE','OBSERVE','OPTIMIZE','REDUCE_CANDIDATE','PAUSE_CANDIDATE']),entityId:MetaIdSchema.nullable(),recommendation:z.string().min(1).max(1200),humanDecisionRequired:z.literal(true)}).strict();

export const MarketingPerformanceAnalysisOutputV1Schema=z.object({
 schemaVersion:z.literal('1.0.0'),analysisVersion:z.literal(1),snapshotId:z.uuid(),workingLanguage:z.enum(['zh','en']),
 overallStatus:z.enum(['STRONG','STABLE','NEEDS_ATTENTION','INSUFFICIENT_DATA']),summary:z.string().min(1).max(2000),
 strongestSignals:z.array(FindingSchema).max(12),weakSignals:z.array(FindingSchema).max(12),validComparisons:z.array(ComparisonSchema).max(12),
 recommendations:z.array(RecommendationSchema).max(20),missingInformation:z.array(z.string().min(1).max(300)).max(20),
 safety:z.object({leadsUnavailable:z.boolean(),cplUnavailable:z.boolean(),metaActionsExecuted:z.literal(false)}).strict(),
 sourceReferences:z.array(z.object({kind:z.enum(['SNAPSHOT','COMPANY_BRAIN','DETERMINISTIC_REVIEW']),reference:z.string().min(1).max(180)}).strict()).min(3).max(20),
}).strict();
export type MarketingPerformanceAnalysisOutputV1=z.infer<typeof MarketingPerformanceAnalysisOutputV1Schema>;

export const MarketingPerformanceAnalysisRecordV1Schema=z.object({
 schemaVersion:z.literal('1.0.0'),analysisId:z.uuid(),snapshotId:z.uuid(),workspaceId:z.uuid(),connectionId:z.uuid(),createdAt:z.iso.datetime(),
 provider:z.string().min(1).max(80),model:z.string().min(1).max(120),usageCallKey:z.string().min(1).max(240).nullable(),output:MarketingPerformanceAnalysisOutputV1Schema,
}).strict();
export type MarketingPerformanceAnalysisRecordV1=z.infer<typeof MarketingPerformanceAnalysisRecordV1Schema>;
