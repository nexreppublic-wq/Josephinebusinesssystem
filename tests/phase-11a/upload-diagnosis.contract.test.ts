import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createTestDatabase} from '../helpers/workflow-test-context.js';
import {LocalPrivateFilesystemAdapter} from '../../integrations/storage/local-filesystem.adapter.js';
import {AssetService} from '../../core/assets/asset-service.js';
import {MediaUploadInputSchema} from '../../schemas/asset/v1/media-asset.schema.js';
import {assetErrorDetail} from '../../core/assets/asset-errors.js';
import {assetErrorText} from '../../apps/dashboard/public/asset-errors.js';
import {assetHttp} from '../../apps/dashboard/asset-http.js';
import {createServer} from 'node:http';
import type {ApplicationDatabase} from '../../database/database.js';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3XcAAAAASUVORK5CYII=','base64');
const input=()=>({requestId:randomUUID(),filename:'fixture.png',source:'USER_UPLOADED',rightsConfirmed:true,paidAdsAllowed:true,consentRequired:false,consentConfirmed:false});
async function* stream(bytes=png){yield bytes;}
test('standalone upload: no campaign, creative, task, provider; conditional consent unchanged; source provider optional',async()=>{
 const db=await createTestDatabase(),root=await mkdtemp(join(tmpdir(),'phase-11a-upload-diagnosis-')),storage=new LocalPrivateFilesystemAdapter(root),service=new AssetService(db,storage);
 try{
  for(const source of ['USER_UPLOADED','EXTERNAL_GENERATED']){
   const p=MediaUploadInputSchema.parse({...input(),source});assert.equal(p.sourceProvider,'');assert.equal(p.campaignId,null);assert.equal(p.taskId,null);assert.equal(p.creativeOutputId,null);
   const asset=await service.upload(p,'image/png',stream());assert.equal(asset.campaignId,null);assert.equal(asset.consent_required,false);assert.equal(asset.consent_confirmed,false);assert.equal(await storage.exists(asset.objectKey),true);assert.equal((await service.detail(asset.id)).id,asset.id);
   const review=await service.submit(asset.id);assert.ok(review.approvalId);assert.equal((await service.detail(asset.id)).status,'IN_REVIEW');
  }
  const external=await service.upload({...input(),source:'EXTERNAL_GENERATED',sourceProvider:'Example external tool'},'image/png',stream());assert.equal(external.source_provider,'Example external tool');assert.equal((await service.list()).length,3);
  await assert.rejects(service.upload({...input(),taskId:randomUUID()},'image/png',stream()),/requires its campaign/);
  assert.equal((await db.query('SELECT id FROM campaigns')).rowCount,0);assert.equal((await db.query('SELECT id FROM tasks')).rowCount,0);assert.equal((await db.query('SELECT id FROM approvals WHERE campaign_id IS NULL')).rowCount,2);
 }finally{await db.close();await rm(root,{recursive:true,force:true});}
});
test('bilingual specific errors: format, size, signatures, rights, consent, relationships, storage; no internal leakage',()=>{
 const cases=[['Unsupported file type or MIME mismatch.','FILE_TYPE_UNSUPPORTED'],['File content does not match its type.','FILE_CONTENT_INVALID'],['Usage rights must be confirmed.','RIGHTS_MISSING'],['Required consent must be confirmed.','CONSENT_MISSING'],['Task must belong to this campaign.','ASSOCIATION_INVALID']] as const;
 for(const [message,code]of cases){assert.equal(assetErrorDetail(new Error(message),'image/png').code,code);for(const lang of ['zh','en']){const text=assetErrorText(code,lang);assert.ok(text.length>5);assert.ok(!text.includes(code));}}
 assert.equal(assetErrorDetail(new Error('File exceeds the permitted size.'),'image/png').code,'IMAGE_TOO_LARGE');assert.equal(assetErrorDetail(new Error('File exceeds the permitted size.'),'video/mp4').code,'VIDEO_TOO_LARGE');
 const error=Object.assign(new Error('private path / SQL / secret'),{code:'ENOSPC'});assert.deepEqual(assetErrorDetail(error,'image/png'),{code:'STORAGE_FAILED',layer:'STORAGE'});assert.ok(!assetErrorText('STORAGE_FAILED','zh').includes('private'));
 assert.equal(assetErrorDetail(new Error('SQL secret'),'image/png').code,'OPERATION_FAILED');
});
test('offline fault diagnosis: storage failure creates no DB record; SQL rollback exposes existing untracked-file risk',async()=>{
 const db=await createTestDatabase(),root=await mkdtemp(join(tmpdir(),'phase-11a-upload-fault-')),storage=new LocalPrivateFilesystemAdapter(root);
 try{
  const failStorage=new Proxy(storage,{get(target,key){if(key==='put')return async()=>{throw Object.assign(new Error('Fixture storage unavailable'),{code:'ENOSPC'});};const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;}});
  await assert.rejects(new AssetService(db,failStorage).upload(input(),'image/png',stream()),/Fixture storage/);assert.equal((await db.query('SELECT id FROM asset_references')).rowCount,0);
  const failDb:ApplicationDatabase={query:db.query.bind(db),exec:db.exec.bind(db),close:async()=>{},transaction:async()=>{throw new Error('Fixture DB transaction failure');}};
  await assert.rejects(new AssetService(failDb,storage).upload(input(),'image/png',stream()),/Fixture DB/);assert.equal((await db.query('SELECT id FROM asset_references')).rowCount,0);
  // Diagnosis, not a safety PASS: archive currently retains an object without a DB row.
  assert.equal((await readdir(root,{recursive:true})).filter(e=>e.endsWith('.png')).length,1);
 }finally{await db.close();await rm(root,{recursive:true,force:true});}
});
test('offline HTTP fixture: standalone upload works; bad signature returns specific localized error, no partial file/row',async()=>{
 const db=await createTestDatabase(),root=await mkdtemp(join(tmpdir(),'phase-11a-upload-http-')),service=new AssetService(db,new LocalPrivateFilesystemAdapter(root)),handler=assetHttp(service),server=createServer((req,res)=>void handler.handle(req,res,new URL(req.url!,'http://localhost')));
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const port=(server.address() as {port:number}).port,url=`http://localhost:${port}`;
 try{const session=await fetch(url+'/api/assets/session'),cookie=session.headers.get('set-cookie')!.split(';')[0]!;
  const upload=async(bytes:Buffer)=>fetch(url+'/api/assets',{method:'POST',headers:{cookie,'content-type':'image/png','x-asset-metadata':encodeURIComponent(JSON.stringify(input()))},body:bytes});
  const bad=await upload(Buffer.alloc(32));assert.equal(bad.status,400);const detail=await bad.json() as any;assert.equal(detail.code,'FILE_CONTENT_INVALID');assert.equal(detail.messages.zh,assetErrorText(detail.code,'zh'));assert.equal((await db.query('SELECT id FROM asset_references')).rowCount,0);
  const entries=await readdir(root,{recursive:true});assert.ok(!entries.some(e=>e.endsWith('.pending')||e.endsWith('.png')));
  const good=await upload(png);assert.equal(good.status,201);assert.equal((await good.json() as any).campaignId,null);
 }finally{await new Promise<void>(r=>server.close(()=>r()));await db.close();await rm(root,{recursive:true,force:true});}
});
