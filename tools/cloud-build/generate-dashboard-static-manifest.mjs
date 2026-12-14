import {createHash} from 'node:crypto';
import {readdir,readFile,writeFile} from 'node:fs/promises';
import {dirname,join,relative,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const publicRoot=join(root,'apps/dashboard/public');
const output=join(root,'apps/dashboard/static-assets.manifest.json');
const files=[];

async function visit(directory){
  const entries=await readdir(directory,{withFileTypes:true});
  entries.sort((a,b)=>a.name.localeCompare(b.name,'en'));
  for(const entry of entries){
    const absolute=join(directory,entry.name);
    if(entry.isSymbolicLink())throw new Error('STATIC_MANIFEST_LINK_REJECTED');
    if(entry.isDirectory()){await visit(absolute);continue;}
    if(!entry.isFile())throw new Error('STATIC_MANIFEST_FILE_TYPE_REJECTED');
    const name=relative(publicRoot,absolute).split(sep).join('/');
    if(name.split('/').some(part=>part.startsWith('.'))||/\.(?:d\.ts|map)$/i.test(name))continue;
    const bytes=await readFile(absolute);
    files.push({path:`/${name}`,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});
  }
}

await visit(publicRoot);
files.sort((a,b)=>a.path.localeCompare(b.path,'en'));
const value=`${JSON.stringify({schemaVersion:'1.0.0',root:'apps/dashboard/public',files},null,2)}\n`;
if(process.argv.includes('--check')){
  if(await readFile(output,'utf8')!==value)throw new Error('STATIC_MANIFEST_STALE');
}else await writeFile(output,value,'utf8');
process.stdout.write(`${JSON.stringify({status:'PASS',mode:process.argv.includes('--check')?'CHECK':'WRITE',files:files.length,output})}\n`);

