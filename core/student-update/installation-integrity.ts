import {createHash} from "node:crypto";
import {lstat,readdir,readFile,writeFile,mkdir} from "node:fs/promises";
import {resolve,relative,dirname,isAbsolute,join} from "node:path";
import {isStudentOwnedPath,type ReleaseFile} from "./upgrade-preflight.js";
function inside(root:string,target:string){const delta=relative(root,target);return delta!==""&&!isAbsolute(delta)&&delta!==".."&&!delta.startsWith(`..${process.platform==="win32"?"\\":"/"}`);}
function safeRelative(path:string){if(typeof path!=="string"||!path||path.startsWith("/")||path.includes("\\")||path.split("/").some(p=>!p||p===".."||p==="."||/[.\s]$/.test(p)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p))||/[\x00-\x1f:*?"<>|]/.test(path))throw new Error("INSTALLATION_PATH_INVALID");}
async function safeFile(root:string,path:string){
  safeRelative(path);let target=root;
  for(const part of path.split("/")){target=join(target,part);const info=await lstat(target);if(info.isSymbolicLink()||info.isFile()&&info.nlink>1)throw new Error("INSTALLATION_LINK_FORBIDDEN");}
  if(!(await lstat(target)).isFile())throw new Error("INSTALLATION_FILE_INVALID");return target;
}
async function noLinkedAncestors(path:string){
  let current=resolve(path);for(;;){if((await lstat(current)).isSymbolicLink())throw new Error("INSTALLATION_LINK_FORBIDDEN");const parent=dirname(current);if(parent===current)break;current=parent;}
}
export async function inspectReleaseCore(root:string,paths:readonly string[]):Promise<ReleaseFile[]>{
  const base=resolve(root);await noLinkedAncestors(base);
  const files:ReleaseFile[]=[];
  const seen=new Set<string>();
  for(const path of paths){safeRelative(path);if(isStudentOwnedPath(path))continue;
    if(seen.has(path.toLowerCase()))throw new Error("INSTALLATION_PATH_DUPLICATE");seen.add(path.toLowerCase());
    let target=base,missing=false;for(const part of path.split("/")){target=join(target,part);
      let info;try{info=await lstat(target);}catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT"){missing=true;break;}throw error;}
      if(info.isSymbolicLink()||info.nlink>1&&info.isFile())throw new Error("INSTALLATION_LINK_FORBIDDEN");}
    if(missing)continue; // A locally deleted official file is a planner conflict.
    if(!inside(base,target)||(await lstat(target)).isDirectory())throw new Error("INSTALLATION_FILE_INVALID");
    files.push({path,sha256:createHash("sha256").update(await readFile(target)).digest("hex")});
  }return files;
}
async function fixtureInventory(root:string,prefix=""):Promise<{files:string[];directories:string[]}>{
  const result:string[]=[],directories:string[]=[];
  for(const entry of await readdir(join(root,prefix),{withFileTypes:true})){
    const path=prefix?`${prefix}/${entry.name}`:entry.name;safeRelative(path);
    const info=await lstat(join(root,path));if(info.isSymbolicLink()||info.isFile()&&info.nlink>1)throw new Error("FIXTURE_LINK_FORBIDDEN");
    if(info.isDirectory()){directories.push(path);const child=await fixtureInventory(root,path);result.push(...child.files);directories.push(...child.directories);}else if(info.isFile())result.push(path);else throw new Error("FIXTURE_SPECIAL_FILE_FORBIDDEN");
  }return {files:result.sort(),directories:directories.sort()};
}
async function assertFixture(root:string){
  if((await lstat(root)).isSymbolicLink())throw new Error("FIXTURE_LINK_FORBIDDEN");
  const marker=JSON.parse(await readFile(join(root,".nexrep-synthetic-fixture.json"),"utf8"));
  if(marker.syntheticOnly!==true||marker.writerStopped!==true)throw new Error("SYNTHETIC_STOPPED_FIXTURE_REQUIRED");
}
/** Only synthetic test installations. No production updater/restore endpoint exists. */
export async function backupSyntheticInstallation(root:string,destination:string){
  root=resolve(root);destination=resolve(destination);await assertFixture(root);
  await noLinkedAncestors(root);await noLinkedAncestors(dirname(destination));
  if(destination===root||inside(root,destination)||inside(destination,root))throw new Error("BACKUP_SCOPE_INVALID");
  const inventory=await fixtureInventory(root);await mkdir(destination,{recursive:false});const files:ReleaseFile[]=[];
  for(const path of inventory.directories)await mkdir(join(destination,path),{recursive:true});
  for(const path of inventory.files){
    const bytes=await readFile(await safeFile(root,path));
    const target=join(destination,path);await mkdir(dirname(target),{recursive:true});await writeFile(target,bytes,{flag:"wx",mode:0o600});
    files.push({path,sha256:createHash("sha256").update(bytes).digest("hex")});
  }
  const manifest={syntheticOnly:true,backupVersion:2,directories:inventory.directories,files};await writeFile(join(destination,".synthetic-backup-manifest.json"),JSON.stringify(manifest),{flag:"wx",mode:0o600});return manifest;
}
export async function restoreSyntheticInstallation(backup:string,destination:string){
  backup=resolve(backup);destination=resolve(destination);
  await noLinkedAncestors(backup);await noLinkedAncestors(dirname(destination));
  if(destination===backup||inside(backup,destination)||inside(destination,backup))throw new Error("RESTORE_SCOPE_INVALID");
  const manifest=JSON.parse(await readFile(join(backup,".synthetic-backup-manifest.json"),"utf8"));
  if(manifest.syntheticOnly!==true||manifest.backupVersion!==2||!Array.isArray(manifest.files)||!Array.isArray(manifest.directories))throw new Error("BACKUP_MANIFEST_INVALID");
  const directories=new Set<string>();for(const path of manifest.directories){safeRelative(path);if(directories.has(path.toLowerCase()))throw new Error('BACKUP_PATH_DUPLICATE');directories.add(path.toLowerCase());const info=await lstat(join(backup,path));if(!info.isDirectory()||info.isSymbolicLink())throw new Error('BACKUP_DIRECTORY_INVALID');}
  // Validate the entire copy before creating a destination; never overwrite an installation.
  const unique=new Set<string>(),verified=new Map<string,Buffer>();
  for(const file of manifest.files){safeRelative(file.path);if(unique.has(file.path.toLowerCase())||directories.has(file.path.toLowerCase()))throw new Error("BACKUP_PATH_DUPLICATE");unique.add(file.path.toLowerCase());
    const target=await safeFile(backup,file.path);
    const bytes=await readFile(target);
    if(createHash("sha256").update(bytes).digest("hex")!==file.sha256)throw new Error("BACKUP_INTEGRITY_FAILED");
    verified.set(file.path,bytes);
  }
  await mkdir(destination,{recursive:false});
  for(const path of manifest.directories)await mkdir(join(destination,path),{recursive:true});
  for(const [path,bytes] of verified){const target=join(destination,path);await mkdir(dirname(target),{recursive:true});await writeFile(target,bytes,{flag:"wx",mode:0o600});}
  return {syntheticOnly:true,restoredFiles:manifest.files.length,overwrittenFiles:0,licenseActivationCalls:0};
}
