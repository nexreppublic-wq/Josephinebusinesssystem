import {execFile} from 'node:child_process';import {promisify} from 'node:util';
import {readdir,lstat,readFile} from 'node:fs/promises';import {createHash} from 'node:crypto';
import {join,relative} from 'node:path';
import {noLinks} from '../../../core/student-update/synthetic-scope.js';
const exec=promisify(execFile);
/** OS corroboration, not a claim to enumerate undeclared/native extensions.
 * A persisted fence plus the declared synthetic writer roster remains mandatory.
 * No process is killed, no lock is removed, no command line is returned. */
export async function windowsQuiescence(workspace:string){
 if(process.platform!=='win32')throw Error('WINDOWS_OS_GATE_NOT_VERIFIED');
 await noLinks(workspace);const files:string[]=[];let bytes=0;
 async function walk(root:string){
  for(const d of await readdir(root,{withFileTypes:true})){
   const p=join(root,d.name);await noLinks(p);const s=await lstat(p);
   if(d.name==='.git'||d.name==='.nexrep-keep'||d.name==='unique-backup.marker')throw Error('PROTECTED_WORKSPACE_REJECTED');
   if(s.isDirectory())await walk(p);
   else if(s.isFile()){
    bytes+=s.size;if(files.length>=30000||bytes>1024**3||s.size>256*1024**2)throw Error('ACCEPTANCE_INVENTORY_LIMIT');files.push(p);
   }else throw Error('ACCEPTANCE_SPECIAL_FILE_REJECTED');
  }
 }await walk(workspace);
 const environment:NodeJS.ProcessEnv={};for(const k of ['SystemRoot','WINDIR','PATH','PSModulePath','TEMP','TMP'])if(process.env[k])environment[k]=process.env[k];
 environment.NEXREP_ACCEPTANCE_SCOPE=workspace;environment.NEXREP_ACCEPTANCE_PID=String(process.pid);
 // File list is recomputed inside this one read-only OS probe, not written into
 // a temporary script. Ancestors/links checked again by PowerShell before open.
 const script=`$ErrorActionPreference='Stop';try{
 $root=$env:NEXREP_ACCEPTANCE_SCOPE;$self=[int]$env:NEXREP_ACCEPTANCE_PID;
 $hits=@(Get-CimInstance Win32_Process|Where-Object {$_.ProcessId -ne $PID -and $_.ProcessId -ne $self -and $_.CommandLine -and $_.CommandLine.IndexOf($root,[StringComparison]::OrdinalIgnoreCase)-ge 0});
 if($hits.Count -gt 0){'ACCEPTANCE_WRITER_PROCESS_ACTIVE';exit 3};
 function Check-Tree([string]$path){foreach($f in [IO.DirectoryInfo]::new($path).EnumerateFileSystemInfos()){
 if(($f.Attributes -band [IO.FileAttributes]::ReparsePoint)-ne 0){throw 'LINK'};
 if(($f.Attributes -band [IO.FileAttributes]::Directory)-ne 0){Check-Tree $f.FullName}else{$h=[IO.File]::Open($f.FullName,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::None);$h.Dispose()}}};
 Check-Tree $root;'CLEAR'
 }catch{'ACCEPTANCE_OS_OCCUPANCY_UNKNOWN_OR_BUSY';exit 4}`;
 try{const r=await exec(join(process.env.SystemRoot??'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{env:environment,windowsHide:true,timeout:30000,maxBuffer:4096});if(r.stdout.trim()!=='CLEAR')throw Error();}
 catch(e){const output=(e as {stdout?:string}).stdout?.trim();throw Error(output==='ACCEPTANCE_WRITER_PROCESS_ACTIVE'?output:'ACCEPTANCE_OS_OCCUPANCY_UNKNOWN_OR_BUSY');}
 // Fingerprint is useful evidence only. It cannot make an unknown writer safe.
 const hash=createHash('sha256');for(const file of files.sort()){await noLinks(file);hash.update(relative(workspace,file));hash.update(createHash('sha256').update(await readFile(file)).digest());}
 return {status:'CLEAR' as const,files:files.length,bytes,sha256:hash.digest('hex'),nativePGliteClosedProof:'NOT_VERIFIED',undeclaredWriters:'NOT_VERIFIED'};
}
