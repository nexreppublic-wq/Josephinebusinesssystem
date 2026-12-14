import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {pathToFileURL} from 'node:url';

const root=process.cwd();
const load=file=>import(pathToFileURL(path.join(root,file)));
const {createDashboardServer}=await load('apps/dashboard/server.ts');
const {classifyCloudRequest}=await load('apps/dashboard/cloud-request-admission.ts');
const {dashboardStaticAssets,FrozenStaticAssetCatalog}=await load('apps/dashboard/static-assets.ts');
const {StudentCloudConfigurationContract}=await load('core/deployment-config/student-cloud-contract.ts');
const {DeploymentConfigurationService}=await load('core/deployment-config/configuration.ts');
const {createTestDatabase,createBaseWorkflow}=await load('tests/helpers/workflow-test-context.ts');

const manifest=JSON.parse(await fsp.readFile(path.join(root,'apps/dashboard/static-assets.manifest.json'),'utf8'));
const sha=value=>createHash('sha256').update(value).digest('hex');
const chromeCandidates=[
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean);
const chromePath=chromeCandidates.find(existsSync);

function browser(chrome,args,timeoutMs=30_000){
  return new Promise((resolve,reject)=>{
    const child=spawn(chrome,args,{stdio:['ignore','pipe','pipe'],windowsHide:true});
    const stdout=[],stderr=[];
    child.stdout.on('data',chunk=>stdout.push(Buffer.from(chunk)));
    child.stderr.on('data',chunk=>stderr.push(Buffer.from(chunk)));
    const timer=setTimeout(()=>{child.kill();reject(new Error('HEADLESS_BROWSER_TIMEOUT'));},timeoutMs);
    child.once('error',error=>{clearTimeout(timer);reject(error);});
    child.once('exit',(code,signal)=>{clearTimeout(timer);resolve({code,signal,stdout:Buffer.concat(stdout).toString('utf8'),stderr:Buffer.concat(stderr).toString('utf8')});});
  });
}

function staticReferences(source,basePath){
  const values=[];
  if(basePath.endsWith('.html'))for(const match of source.matchAll(/(?:src|href)=["']([^"']+)["']/g))values.push(match[1]);
  if(basePath.endsWith('.js'))for(const match of source.matchAll(/(?:from\s*|import\s*\(|import\s+)["']([^"']+\.js(?:\?[^"']*)?)["']/g))values.push(match[1]);
  return values.filter(value=>value.startsWith('/')||value.startsWith('./')||value.startsWith('../'));
}

async function verifyStaticGraph(baseUrl,catalog){
  const queue=staticReferences(catalog.get('/index.html').bytes.toString('utf8'),'/index.html').map(value=>new URL(value,`${baseUrl}/index.html`).pathname+new URL(value,`${baseUrl}/index.html`).search);
  const visited=new Set();
  while(queue.length){
    const requestPath=queue.shift();if(visited.has(requestPath))continue;visited.add(requestPath);
    const url=new URL(requestPath,baseUrl),asset=catalog.get(url.pathname);
    assert.ok(asset,`Manifest asset missing for ${requestPath}`);
    assert.equal(classifyCloudRequest({method:'GET',url:requestPath},catalog).kind,'STATIC',requestPath);
    const response=await fetch(url);assert.equal(response.status,200,requestPath);
    assert.equal(response.headers.get('content-type'),asset.contentType,requestPath);
    const bytes=Buffer.from(await response.arrayBuffer());assert.equal(sha(bytes),asset.sha256,requestPath);
    if(url.pathname.endsWith('.js'))for(const value of staticReferences(bytes.toString('utf8'),url.pathname)){
      const child=new URL(value,url);queue.push(child.pathname+child.search);
    }
  }
  return visited;
}

async function runHomepage(catalog,label){
  const database=await createTestDatabase();await new DeploymentConfigurationService(database).initializeCurrentDeployment();await createBaseWorkflow(database);
  let durableAdmissions=0,readOnlyAdmissions=0;
  const gate={
    license:{assertReady(){}},
    run:async work=>{durableAdmissions++;return work();},
    runReadOnly:async(_id,work)=>{readOnlyAdmissions++;return work();},
  };
  const cloudConfiguration=new StudentCloudConfigurationContract(database,gate);
  const server=createDashboardServer(database,undefined,{productionMode:true,ownerAuthorized:()=>true,cloudConfiguration,staticAssets:catalog});
  const requests=[];server.on('request',(request,response)=>{response.once('finish',()=>requests.push({url:request.url,status:response.statusCode,type:String(response.getHeader('content-type')??'')}));});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const address=server.address();if(!address||typeof address==='string')throw new Error('BROWSER_TEST_LISTENER_MISSING');
  const baseUrl=`http://127.0.0.1:${address.port}`;
  const userData=await fsp.mkdtemp(path.join(root,'tests',`.tmp-v23-browser-${label}-`));
  try{
    const before=durableAdmissions,loaded=await verifyStaticGraph(baseUrl,catalog);
    assert.equal(durableAdmissions,before,'Static graph must not enter the durable gate.');
    for(const required of ['/sales-center.css?v=workflow-p0-1','/app.js?v=owner-uat-consolidation-p0','/sales-center.js?v=workflow-p0-1'])assert.ok(loaded.has(required),required);
    if(!chromePath)throw new Error('HEADLESS_BROWSER_NOT_AVAILABLE');
    const result=await browser(chromePath,[
      '--headless=new','--disable-gpu','--disable-background-networking','--disable-default-apps','--no-first-run','--no-default-browser-check',
      `--user-data-dir=${userData}`,'--virtual-time-budget=15000','--dump-dom',`${baseUrl}/#/home`,
    ]);
    assert.equal(result.code,0,`Browser exit ${result.code}/${result.signal}: ${result.stderr}`);
    assert.doesNotMatch(result.stderr,/CONSOLE.*ERROR|Uncaught|SyntaxError|Failed to load resource/i);
    assert.equal((result.stdout.match(/class="card employee-card /g)??[]).length,4,JSON.stringify({requests,stderr:result.stderr,dom:result.stdout.slice(-1200)}));
    assert.doesNotMatch(result.stdout,/正在载入真实资料|Loading real data/i);
    for(const required of ['/sales-center.css?v=workflow-p0-1','/app.js?v=owner-uat-consolidation-p0','/sales-center.js?v=workflow-p0-1']){
      const record=requests.find(value=>value.url===required);assert.ok(record,`Browser did not request ${required}`);assert.equal(record.status,200,required);
      const asset=catalog.get(new URL(required,baseUrl).pathname);assert.equal(record.type,asset.contentType,required);
    }
    assert.ok(durableAdmissions>0,'Homepage APIs must keep the durable business gate.');
    return{requests:requests.length,durableAdmissions,readOnlyAdmissions};
  }finally{
    await new Promise(resolve=>server.close(()=>resolve()));await database.close();await fsp.rm(userData,{recursive:true,force:true});
  }
}

test('real index loads every module with cache-busters and renders four employees in a headless browser',async()=>{
  await runHomepage(dashboardStaticAssets,'normal');
});

test('frozen manifest serves the complete homepage after a slow source disk disappears',async()=>{
  const directory=await fsp.mkdtemp(path.join(root,'tests','.tmp-v23-slow-static-')),copy=path.join(directory,'public');
  try{
    await fsp.cp(path.join(root,'apps/dashboard/public'),copy,{recursive:true});
    let opened=0;const slowCatalog=new FrozenStaticAssetCatalog(copy,manifest,()=>{opened++;Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,2);});
    assert.equal(opened,manifest.files.length);await fsp.rm(copy,{recursive:true,force:true});
    await runHomepage(slowCatalog,'slow');
  }finally{await fsp.rm(directory,{recursive:true,force:true});}
});
