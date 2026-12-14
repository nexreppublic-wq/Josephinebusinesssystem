import { readFile,readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PGliteDatabase } from "../../database/dev/pglite-database.js";
import { MissingInputService,reportedMissingFields } from "../../core/missing-input/missing-input.service.js";
import { assertNoSecrets } from "../../core/agent-runtime/secret-guard.js";
import type { ApplicationDatabase } from "../../database/database.js";
export class ArchivedValidationFixtureError extends Error {
  constructor(){super("Validation fixture is unavailable.");this.name="ArchivedValidationFixtureError";}
}
export async function assertCapturedValidationVisible(db:ApplicationDatabase,id:string){
  const row=await db.query("SELECT t.id FROM tasks t JOIN campaigns c ON c.id=t.campaign_id WHERE t.id=$1 AND COALESCE(c.metadata->>'cleanupArchived','false')<>'true'",[id]);
  if(!row.rows[0])throw new ArchivedValidationFixtureError();
}
const path=resolve(fileURLToPath(new URL("../../",import.meta.url)),"storage/phase-09-final-runtime-74127677-adf7-4907-9940-34aa434ed21c");
const taskId="52e5523a-2638-4bc7-9155-3f608b1b57bd";
const sourceRunId="8579eb07-7e2e-4065-98bf-ae65221e22e0";
let database:Promise<PGliteDatabase>|null=null;
async function service(){if(!existsSync(resolve(path,"final-ads-certification")))throw new Error("Development validation fixture is not installed");database??=PGliteDatabase.persistent(path);const db=await database;await assertCapturedValidationVisible(db,taskId);return new MissingInputService(db,[process.env.AI_PROVIDER_API_KEY,process.env.OPENAI_API_KEY].filter((s):s is string=>Boolean(s)));}
export async function initializeCapturedMissingInput(){
  if(!existsSync(resolve(path,"final-ads-certification")))return; // Student deployments need no local fixture.
  let instance:MissingInputService;
  try{instance=await service();}catch(error){if(error instanceof ArchivedValidationFixtureError)return;throw error;}
  const root=resolve(path,"final-ads-certification");
  const directories=(await readdir(root)).filter(name=>name.startsWith("inspection-"));
  const candidate=JSON.parse(await readFile(resolve(root,directories[0]!,"provider-candidate.json"),"utf8"));
  assertNoSecrets(candidate,"captured Human UX fixture",[process.env.AI_PROVIDER_API_KEY,process.env.OPENAI_API_KEY].filter((s):s is string=>Boolean(s)));
  const row=await instance.db.query<{metadata:any}>("SELECT metadata FROM tasks WHERE id=$1",[taskId]);
  if(!row.rows[0]?.metadata.missingInputRequest)await instance.register(taskId,sourceRunId,reportedMissingFields(candidate.launchPreparation.checklist.filter((i:any)=>i.status==="BLOCKED")));
}
export async function capturedMissingInputView(){return {...await (await service()).view(taskId),developmentTest:true};}
export async function provideCapturedMissingInput(raw:unknown){return (await service()).provide(taskId,raw);}
