// Read-only, bounded discovery. Never imports START/SETUP/license or opens a DB.
import {lstat,readdir,readFile} from 'node:fs/promises';
import {resolve,join,dirname} from 'node:path';
import {createHash} from 'node:crypto';
export const V7_MANIFEST_SHA256='b867af18399eb978fc7d82ca64eb0e4ae14136a385a18f58e9ba68dd8c54618e';
const hash=b=>createHash('sha256').update(b).digest('hex');
const knownData=new Set(['storage','data','crm','approvals','brain','employee-memory','student-personalization','credentials','custom','uploads','backups','license-profile','node_modules']);
const privateName=name=>/^\.env(?:\.|$)/i.test(name)||/^(?:installation|license|credentials|secrets)\.json$/i.test(name)||/\.(?:key|pem|p12|pfx|db|sqlite3?|backup|dump|log)$/i.test(name);
async function info(file){try{return await lstat(file);}catch(e){if(e.code==='ENOENT')return null;throw Error('INSTALLATION_METADATA_UNREADABLE');}}
async function noLinkAncestors(root){let p=resolve(root);for(;;){const s=await lstat(p);if(s.isSymbolicLink())throw Error('INSTALLATION_LINK_FORBIDDEN');const next=dirname(p);if(next===p)break;p=next;}}
function validatePath(p){if(typeof p!=='string'||!p||p.includes('\\')||/[\x00-\x1f:*?"<>|]/.test(p)||p.split('/').some(s=>!s||s==='.'||s==='..'||/[.\s]$/.test(s)||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s)))throw Error('MANIFEST_PATH_INVALID');}
async function publicBytes(root,p,max=8*1024*1024){validatePath(p);let cursor=root;for(const part of p.split('/')){cursor=join(cursor,part);const s=await lstat(cursor);if(s.isSymbolicLink()||s.isFile()&&s.nlink!==1)throw Error('INSTALLATION_LINK_FORBIDDEN');}
 const s=await lstat(cursor);if(!s.isFile()||s.size>max)throw Error('INSTALLATION_PUBLIC_FILE_INVALID');return readFile(cursor);}
/** The pin is supplied by the reviewed updater, never by an installation or
 * downloaded release. Non-default pins are for isolated tests/approved future V7 exports. */
export async function inspectV7Installation(root,{manifestSha256=V7_MANIFEST_SHA256,reviewedExtensions=[]}={}){
 root=resolve(root);await noLinkAncestors(root);
 // Never adopt a Git checkout as a student installation.
 if(await info(join(root,'.git')))throw Error('DEVELOPMENT_WORKTREE_NOT_INSTALLATION');
 const bytes=await publicBytes(root,'.student-export-manifest.json');
 if(hash(bytes)!==manifestSha256)throw Error('V7_BASELINE_NOT_RECOGNIZED');
 const m=JSON.parse(bytes.toString('utf8'));
 if(m.schemaVersion!=='1.0.0'||m.exportId!=='STUDENT_AI_BUSINESS_SYSTEM_MASTER_TEMPLATE_V1_CLEAN_EXPORT'||m.fileCount!==m.files?.length||m.files.length>5000)throw Error('V7_MANIFEST_INVALID');
 const files=new Map(),folded=new Set();
 for(const f of m.files){validatePath(f.path);if(!/^[a-f0-9]{64}$/.test(f.sha256)||folded.has(f.path.toLowerCase()))throw Error('V7_MANIFEST_INVALID');folded.add(f.path.toLowerCase());files.set(f.path,f.sha256);}
 if(!['START.mjs','START-WINDOWS.cmd','package.json'].every(p=>files.has(p)))throw Error('V7_ENTRY_NOT_RECOGNIZED');
 const extensionFiles=new Map();
 for(const f of reviewedExtensions){validatePath(f.path);if(!/^(?:extensions|student-extensions)\//.test(f.path)||!/^[a-f0-9]{64}$/.test(f.sha256)||extensionFiles.has(f.path))throw Error('EXTENSION_REVIEW_INVALID');extensionFiles.set(f.path,f.sha256);}
 const conflicts=[],unknown=[],protectedRoots=[];let visited=0;
 async function scan(dir,prefix=''){
  for(const entry of await readdir(dir,{withFileTypes:true})){
   if(++visited>12000)throw Error('INSTALLATION_SCAN_LIMIT');
   const rel=prefix?prefix+'/'+entry.name:entry.name;validatePath(rel);
   const s=await lstat(join(root,rel));
   // Opaque student data/credentials and rebuildable dependencies: no content read.
   if(!prefix&&(knownData.has(entry.name.toLowerCase())||entry.name==='config')||privateName(entry.name)){
    protectedRoots.push(rel);if(s.isSymbolicLink()&&entry.name!=='node_modules')conflicts.push('PROTECTED_LINK_REQUIRES_REVIEW');continue;
   }
   if(entry.name==='.git')throw Error('DEVELOPMENT_WORKTREE_NOT_INSTALLATION');
   if(s.isSymbolicLink()||s.isFile()&&s.nlink!==1)throw Error('INSTALLATION_LINK_FORBIDDEN');
   if(s.isDirectory()){
    if(rel==='extensions'||rel==='student-extensions'){protectedRoots.push(rel);if(![...extensionFiles.keys()].some(p=>p.startsWith(rel+'/'))){unknown.push(rel);continue;}}
    if(files.has(rel))throw Error('INSTALLATION_PATH_KIND_CHANGED');
    await scan(join(root,rel),rel);
   }else if(s.isFile()){
    if(rel==='.student-export-manifest.json'||rel==='.nexrep-synthetic-fixture.json')continue;
    if(!files.has(rel)&&!extensionFiles.has(rel))unknown.push(rel);
   }else throw Error('INSTALLATION_SPECIAL_FILE_FORBIDDEN');
  }
 }
 await scan(root);
 for(const [p,expected] of extensionFiles){if(!await info(join(root,p))||hash(await publicBytes(root,p,64*1024*1024))!==expected)conflicts.push('REVIEWED_EXTENSION_CHANGED:'+p);}
 const local=[];
 for(const [p,expected] of files){
  if(knownData.has(p.split('/')[0].toLowerCase())||p.startsWith('config/')||privateName(p.split('/').at(-1)))continue;
  if(!await info(join(root,p))){conflicts.push('MISSING_OFFICIAL_FILE:'+p);continue;}
  const got=hash(await publicBytes(root,p,64*1024*1024));local.push({path:p,sha256:got});if(got!==expected)conflicts.push('MODIFIED_OFFICIAL_FILE:'+p);
 }
 return {schema:1,root,recognizedVersion:7,baselineManifestSha256:hash(bytes),localCore:local,protectedRoots:[...new Set(protectedRoots)].sort(),unknownExtensions:unknown.sort(),conflicts,status:conflicts.length||unknown.length?'BLOCKED':'IDENTIFIED_READ_ONLY',openedDatabases:0,readPrivateProfiles:false,licenseAction:'PRESERVE_EXISTING_IDENTITY_NO_ACTIVATION',productionApplyAvailable:false};
}
/** No drive scan, registry search or default License-profile access. Ambiguous
 * installs are returned to the human; never select the newest directory. */
export async function discoverV7Installations(roots,{manifestSha256=V7_MANIFEST_SHA256}={}){
 if(!Array.isArray(roots)||roots.length>16)throw Error('DISCOVERY_SCOPE_LIMIT');
 const found=[],rejected=[];
 for(const root of [...new Set(roots.map(p=>resolve(p)))]){
  try{if(!await info(join(root,'.student-export-manifest.json')))continue;found.push(await inspectV7Installation(root,{manifestSha256}));}
  catch(e){rejected.push({root,code:/^[A-Z0-9_]+$/.test(e.message)?e.message:'INSTALLATION_INSPECTION_STOPPED'});}
 }
 return {status:found.length===1&&!rejected.length?'SINGLE_INSTALLATION':found.length>1?'AMBIGUOUS_INSTALLATIONS':'REVIEW_REQUIRED',installations:found,rejected};
}
