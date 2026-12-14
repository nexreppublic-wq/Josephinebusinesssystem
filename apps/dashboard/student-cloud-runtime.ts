import type {IncomingMessage,ServerResponse} from 'node:http';
import {CloudUpgradeCoordinator,type CloudLicensePort} from '../../core/student-update/cloud-coordination.js';
import {classifyCloudRequest} from './cloud-request-admission.js';
export interface CloudBusinessRuntime {pauseWorkers:()=>Promise<void>;stop:()=>Promise<void>;handleRequest:(req:IncomingMessage,res:ServerResponse)=>void;health:()=>Promise<void>}
/** F gateway-compatible lifecycle facade. F retains startup/mount/License checks
 * and supplies its real business factory. Never imports a profile, activates an
 * identity, starts listening, hydrates credentials or runs a migration itself. */
export async function startProductionDashboard(input:{auth:unknown;listen:false;license:CloudLicensePort;coordinator:CloudUpgradeCoordinator;
  openBusiness:(input:{auth:unknown;listen:false})=>Promise<CloudBusinessRuntime>}){
  if(input.listen!==false||input.coordinator.license!==input.license)throw new Error('CLOUD_EXPLICIT_GATE_REQUIRED');
  input.license.assertReady();const runtime=await input.coordinator.run(()=>input.openBusiness({auth:input.auth,listen:false}));
  let stop:Promise<void>|undefined;
  return {stop:()=>stop??=(async()=>{await input.coordinator.quiesce(()=>runtime.pauseWorkers(),()=>runtime.stop());})(),
    health:()=>runtime.health(),
    handleRequest:(req:IncomingMessage,res:ServerResponse)=>{
      const admission=classifyCloudRequest(req);
      const dispatch=()=>new Promise<void>((done,reject)=>{
        let finished=false;const finish=()=>{if(!finished){finished=true;done();}};res.once('finish',finish);res.once('close',finish);
        try{runtime.handleRequest(req,res);}catch(error){reject(error);}
      });
      const operation=admission.kind==='STATIC'?dispatch():admission.kind==='READ_ONLY'?
        (input.coordinator.hasReadOnlyOperation?dispatch():input.coordinator.runReadOnly(admission.queryId,dispatch)):input.coordinator.run(dispatch);
      void operation.catch(()=>{if(!res.headersSent){res.writeHead(503,{'content-type':'application/json'});res.end(JSON.stringify({code:'CLOUD_LICENSE_OR_UPGRADE_NOT_READY'}));}else res.destroy();});
    }};
}
