import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {z} from 'zod';
import {verifyOfficialRelease,lifecycleUpgradePlan,type OfficialRelease} from '../../core/student-update/release-lifecycle.js';
import {inspectReleaseCore} from '../../core/student-update/installation-integrity.js';

const File=z.object({path:z.string(),sha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
const Release=z.object({version:z.number().int().positive(),releaseId:z.string().min(1),contractVersion:z.string().min(1),
  migrations:z.array(z.string()),files:z.array(File),sourceCommit:z.string().regex(/^[a-f0-9]{40}$/),fingerprint:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
const Signed=z.object({release:Release,signature:z.string().min(1)}).strict();
const Migration=z.object({id:z.string(),sha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
const Bundle=z.object({installed:Signed,catalog:z.array(Signed),targetReleaseId:z.string().min(1),
  appliedMigrations:z.array(Migration),targetMigrations:z.array(Migration)}).strict();

/** Read-only entry point. A supplied key is not an approved production trust anchor. */
export async function runStudentUpgradePreflight(options:{bundlePath:string;installationRoot:string;publicKeyPath:string;platform:'desktop'|'railway'}){
  const bundle=Bundle.parse(JSON.parse(await readFile(options.bundlePath,'utf8')));
  const key=await readFile(options.publicKeyPath,'utf8');
  const verify=(item:z.infer<typeof Signed>):OfficialRelease=>verifyOfficialRelease(item.release,item.signature,key);
  const installed=verify(bundle.installed),catalog=bundle.catalog.map(verify),target=catalog.find(r=>r.releaseId===bundle.targetReleaseId);
  if(!target)throw new Error('UPGRADE_TARGET_NOT_IN_CATALOG');
  const paths=[...new Set([...installed.files,...target.files].map(f=>f.path))];
  const local=await inspectReleaseCore(options.installationRoot,paths);
  return {...lifecycleUpgradePlan({installed,target,catalog,local,platform:options.platform,appliedMigrations:bundle.appliedMigrations,targetMigrations:bundle.targetMigrations}),
    suppliedKeySignaturesVerified:true,productionTrustAnchorApproved:false,scope:'READ_ONLY_PREFLIGHT',writesPerformed:0};
}
if(resolve(process.argv[1]??'')===fileURLToPath(import.meta.url)){
  const args=process.argv.slice(2),values=new Map<string,string>();
  for(let i=0;i<args.length;i+=2){if(!['--bundle','--installation','--public-key','--platform'].includes(args[i]!)||!args[i+1]||values.has(args[i]!))throw new Error('PREFLIGHT_ARGUMENTS_INVALID');values.set(args[i]!,args[i+1]!);}
  const platform=values.get('--platform');
  if(values.size!==4||!['desktop','railway'].includes(platform??''))throw new Error('Use --bundle FILE --installation DIR --public-key FILE --platform desktop|railway');
  runStudentUpgradePreflight({bundlePath:values.get('--bundle')!,installationRoot:values.get('--installation')!,publicKeyPath:values.get('--public-key')!,platform:platform as 'desktop'|'railway'})
    .then(result=>process.stdout.write(JSON.stringify(result,null,2)+'\n')).catch(error=>{process.stderr.write(`${error.message}\n`);process.exitCode=1;});
}
