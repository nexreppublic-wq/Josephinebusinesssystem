import {resolve,dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {discoverV7Installations} from './installation-probe.mjs';
/** Shipped candidate is read-only for real V7. The existing synthetic switch
 * remains separate, and no environment flag can enable a production apply. */
export async function runWindowsUpgradeAssistant(args,base=resolve(import.meta.dirname,'../../..')){
 if(args.length>1||args.some(a=>a.startsWith('--')))throw Error('EXPLICIT_INSTALLATION_FOLDER_ONLY');
 const parent=dirname(base);
 const discovery=await discoverV7Installations(args.length?[resolve(args[0])]:[base,join(parent,'Student-AI-Business-System'),join(parent,'AI-Business-System'),join(parent,'student-clean-export-v7-verified')]);
 return {mode:'READ_ONLY_V7_UPGRADE_ASSISTANT',...discovery,readyToUpgrade:false,
  blockers:[...new Set(['OFFICIAL_V8_SIGNED_RELEASE_NOT_PROVISIONED','V7_OS_WRITER_QUIESCENCE_NOT_VERIFIED','VERIFIED_BACKUP_AND_RECOVERY_RECEIPT_REQUIRED',...(discovery.status==='SINGLE_INSTALLATION'?[]:['EXPLICIT_INSTALLATION_SELECTION_REQUIRED'])])],
  guarantee:'No source writes, DB opens, License reads/activation, downloads or subprocess execution.',
  next:'Keep this window open. The current candidate will not modify your installation. / 请保留此窗口；当前候选不会修改原安装。'};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{console.log(JSON.stringify(await runWindowsUpgradeAssistant(process.argv.slice(2)),null,2));process.exitCode=2;}
 catch{console.error('UPGRADE_STOPPED_NO_INSTALLATION_CHANGED / 升级已停止，未修改原安装。');process.exitCode=1;}
}
