import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
// Shared presentation tokens now have explicit declarations for Node verification.
import { brandPresentationTokens, contrast } from '../../apps/dashboard/public/brand-theme.js';

const execFileAsync=promisify(execFile);
const reopenChild=fileURLToPath(new URL('../helpers/persistent-reopen-child.ts',import.meta.url));
test('four employee histories and preferences survive physical close/reopen; cross-workspace IDs fail closed',async()=>{
  await mkdir(resolve('dist'),{recursive:true});
  const directory=await mkdtemp(join(resolve('dist'),'employee-workspaces-'));
  const databasePath=join(directory,'db'),statePath=join(directory,'reopen-state.json'),payload=join(directory,'reopen-payload.json');
  try{
    await writeFile(payload,JSON.stringify({databasePath,statePath}),'utf8');
    const created=await execFileAsync(process.execPath,['--import','tsx',reopenChild,'employee-workspaces-create',payload],{windowsHide:true});
    assert.deepEqual(JSON.parse(created.stdout),{status:'PASS',mode:'employee-workspaces-create'});
    const reopened=await execFileAsync(process.execPath,['--import','tsx',reopenChild,'employee-workspaces-reopen',payload],{windowsHide:true});
    assert.deepEqual(JSON.parse(reopened.stdout),{status:'PASS',mode:'employee-workspaces-reopen'});
  }finally{await rm(directory,{recursive:true,force:true});}
});
test('NexRep vs Lumora palette tokens visibly differ while text and focus meet AA',()=>{
  const nexrep=brandPresentationTokens({primaryColor:'#40C9BB',secondaryColor:'#F26522'});
  const lumora=brandPresentationTokens({primaryColor:'#7555B7',secondaryColor:'#B24D79'});
  for(const token of ['--brand-sidebar','--cmd-orange','--cmd-teal','--cmd-surface-raised','--brand-ink'])assert.notEqual(nexrep[token],lumora[token]);
  for(const primary of ['#40C9BB','#7555B7','#FFFF00','#112244','#FAAAAA','#00FF00']){
    const t=brandPresentationTokens({primaryColor:primary,secondaryColor:primary});
    assert.ok(contrast(primary,t['--brand-on-primary'])>=4.5);
    assert.ok(contrast('#FFFFFF',t['--brand-ink'])>=4.5);
    assert.ok(contrast(t['--brand-sidebar'],t['--brand-sidebar-accent'])>=4.5);
    assert.ok(contrast('#111722',t['--cmd-orange'])>=4.5);
    assert.ok(contrast(t['--cmd-orange'],t['--cmd-on-accent'])>=4.5);
  }
});
test('all applicable surfaces consume ACTIVE palette, statuses stay semantic, scopes survive edit',async()=>{
  const [css,app,prefs]=await Promise.all(['styles.css','app.js','working-preferences.js'].map(name=>readFile(`apps/dashboard/public/${name}`,'utf8')));
  assert.ok(css && app && prefs);
  for(const selector of ['.side-nav','.bottom-nav','.card','.button.accent','.chat-message.human','.crm-empty','.progress-track>span','.employee-workspace-summary'])assert.ok(css.includes(selector));
  assert.match(css,/status-pill.live\{color:#75dfba/);assert.match(css,/status-pill.waiting\{color:#f5bc5d/);
  assert.match(app,/applyBrandPresentation\(root,identity\)/);
  assert.match(app,/savedConversation.conversationType!==context.type/);
  assert.match(prefs,/agentId: previous.agentId/);assert.match(prefs,/if\(!confirm/);
  assert.match(prefs,/preferences.employeeTitle/);assert.match(prefs,/preferences.returnChat/);
  assert.match(css,/\.status-pill.live:before,\.connection-dot\{background:#209971/);
  assert.match(css,/\.notice.warn,\.strategy-warning\{background:#fff0df/);
  assert.match(css,/\.home-command-mode \.status-pill.pending,\s*\.home-command-mode \.status-pill.waiting\{color:#f5bc5d/);
});
