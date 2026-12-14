import {lstat,readFile,realpath} from 'node:fs/promises';
import {resolve,relative,dirname,join,isAbsolute,sep} from 'node:path';
import {createHash} from 'node:crypto';import {z} from 'zod';
const Label=z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
export const CloudVolumeBindingSchema=z.object({projectId:Label,environmentId:Label,serviceId:Label,volumeId:z.string().uuid()}).strict();
export type CloudVolumeBinding=z.infer<typeof CloudVolumeBindingSchema>;
export const cloudVolumeBindingSha256=(binding:CloudVolumeBinding)=>createHash('sha256').update(JSON.stringify(CloudVolumeBindingSchema.parse(binding))).digest('hex');
const Relative=z.string().min(1).max(200).refine(p=>!isAbsolute(p)&&!p.includes('\\')&&!/[\x00-\x1f:*?"<>|]/.test(p)&&p.split('/').every(s=>s&&s!=='.'&&s!=='..'&&!/[.\s]$/.test(s)&&!/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s)));
const Mapping=z.object({format:z.literal(1),binding:CloudVolumeBindingSchema,studentExtensions:Relative,studentCustom:Relative}).strict();
async function noLinks(p:string){for(let q=resolve(p);;){const s=await lstat(q);if(s.isSymbolicLink())throw new Error('CLOUD_STORAGE_LINK_FORBIDDEN');const parent=dirname(q);if(parent===q)break;q=parent;}}
const within=(root:string,p:string)=>{const r=relative(root,p);return !!r&&!isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+sep);};
/** Never mkdir/move/backfill an existing Volume. A missing legacy extension
 * mapping requires an explicit inspected migration plan, not empty defaults. */
export async function inspectCloudExtensionLayout(root:string,binding:CloudVolumeBinding){
  root=resolve(root);CloudVolumeBindingSchema.parse(binding);await noLinks(root);if(await realpath(root)!==root)throw new Error('CLOUD_VOLUME_PATH_INVALID');
  const markerPath=join(root,'student-volume.json'),mapPath=join(root,'student-extension-map.json');
  for(const p of [markerPath,mapPath]){let s;try{s=await lstat(p);}catch{throw new Error('CLOUD_EXTENSION_MAPPING_REQUIRED');}if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>16384)throw new Error('CLOUD_STORAGE_MARKER_INVALID');}
  const marker=z.object({version:z.literal(2),state:z.literal('READY'),...CloudVolumeBindingSchema.shape}).strict().parse(JSON.parse(await readFile(markerPath,'utf8')));
  if(Object.entries(binding).some(([k,v])=>marker[k as keyof typeof marker]!==v))throw new Error('CLOUD_VOLUME_BINDING_CONFLICT');
  const mapping=Mapping.parse(JSON.parse(await readFile(mapPath,'utf8')));
  if(JSON.stringify(mapping.binding)!==JSON.stringify(CloudVolumeBindingSchema.parse(binding)))throw new Error('CLOUD_EXTENSION_BINDING_CONFLICT');
  const protectedRoots=['database','assets','usage','license','private-config','tmp'].map(p=>join(root,p));
  const extensions=resolve(root,mapping.studentExtensions),custom=resolve(root,mapping.studentCustom),all=[...protectedRoots,extensions,custom];
  for(const p of all){if(!within(root,p))throw new Error('CLOUD_EXTENSION_OUTSIDE_VOLUME');await noLinks(p);if(!(await lstat(p)).isDirectory()||await realpath(p)!==p)throw new Error('CLOUD_EXTENSION_DIRECTORY_INVALID');}
  for(let i=0;i<all.length;i++)for(let j=i+1;j<all.length;j++)if(all[i]===all[j]||within(all[i]!,all[j]!)||within(all[j]!,all[i]!))throw new Error('CLOUD_EXTENSION_PATH_OVERLAP');
  const pg=await lstat(join(root,'database/PG_VERSION'));if(!pg.isFile()||pg.isSymbolicLink()||pg.nlink!==1)throw new Error('CLOUD_EXISTING_DATABASE_REQUIRED');
  return {root,binding,extensions,custom,protectedRoots,mappingSha256:createHash('sha256').update(await readFile(mapPath)).digest('hex'),writesPerformed:0 as const};
}
