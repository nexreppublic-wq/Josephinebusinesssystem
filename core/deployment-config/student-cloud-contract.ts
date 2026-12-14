import {createHash} from 'node:crypto';import {z} from 'zod';
import type {ApplicationDatabase} from '../../database/database.js';
import {DeploymentConfigurationV1Schema,DeploymentVisualIdentityV1Schema} from './configuration.js';
import {assertNoSecrets} from '../agent-runtime/secret-guard.js';
import type {CloudUpgradeCoordinator} from '../student-update/cloud-coordination.js';

const LegacyVisual=DeploymentVisualIdentityV1Schema.omit({themeStudio:true}).strict();
export const StudentCloudV7Schema=DeploymentConfigurationV1Schema.omit({initialTheme:true,studentPersonalization:true}).extend({visualIdentity:LegacyVisual.nullable().default(null)}).strict();
const version=(value:unknown)=>{if(value===undefined)return '1' as const;if(value!=='1'&&value!=='2')throw new Error('CLOUD_CONFIGURATION_VERSION_UNSUPPORTED');return value;};
const protectedValue=(c:z.infer<typeof DeploymentConfigurationV1Schema>)=>({initialTheme:c.initialTheme,studentPersonalization:c.studentPersonalization,visualIdentity:c.visualIdentity});
const digest=(c:z.infer<typeof DeploymentConfigurationV1Schema>)=>createHash('sha256').update(JSON.stringify(protectedValue(c))).digest('hex');
function legacy(c:z.infer<typeof DeploymentConfigurationV1Schema>){
  const {initialTheme:_,studentPersonalization:__,...base}=c;
  if(base.visualIdentity){const {themeStudio:___,...visual}=base.visualIdentity;base.visualIdentity=visual;}
  return StudentCloudV7Schema.parse(base);
}
/** Version 1 is the default wire projection, never a downgrade of stored JSON.
 * V1 general Settings writes preserve all V2 protected fields. A stale revision
 * or extension digest stops; unknown versions/fields fail strict validation.
 * F must route ALL config reads/writes through this adapter before V2 writes. */
export class StudentCloudConfigurationContract {
  constructor(readonly db:ApplicationDatabase,readonly gate:CloudUpgradeCoordinator){}
  async #snapshot(){const r=(await this.db.query<{content:unknown;revision:number}>('SELECT content,revision FROM deployment_configuration WHERE singleton=true')).rows[0];if(!r)throw new Error('CLOUD_CONFIGURATION_MISSING');const content=DeploymentConfigurationV1Schema.parse(r.content),raw=r.content as Record<string,unknown>;
    return {content,revision:r.revision,hasExtensions:Object.hasOwn(raw,'initialTheme')||Object.hasOwn(raw,'studentPersonalization')||!!content.visualIdentity?.themeStudio};}
  async read(acceptVersion?:unknown){const selected=version(acceptVersion);return this.gate.run(async()=>{const s=await this.#snapshot();return {contractVersion:selected,revision:s.revision,content:selected==='1'?legacy(s.content):s.content,extensionDigest:digest(s.content)};});}
  async saveGeneral(input:{version:unknown;content:unknown;expectedRevision:number;extensionDigest?:string}){
    const selected=version(input.version),parsed=selected==='1'?StudentCloudV7Schema.parse(input.content):DeploymentConfigurationV1Schema.parse(input.content);
    return this.gate.run(async()=>{
      const current=await this.#snapshot();
      if(current.revision!==input.expectedRevision||selected==='2'&&input.extensionDigest!==digest(current.content))throw new Error('CLOUD_CONFIGURATION_CONFLICT');
      const content=DeploymentConfigurationV1Schema.parse({...parsed,...protectedValue(current.content)});assertNoSecrets(content,'Cloud versioned configuration');
      const stored=current.hasExtensions?content:legacy(content);
      const result=await this.db.query<{revision:number}>('UPDATE deployment_configuration SET content=$1::jsonb,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE singleton=true AND revision=$2 RETURNING revision',[JSON.stringify(stored),input.expectedRevision]);
      if(!result.rows[0])throw new Error('CLOUD_CONFIGURATION_CONFLICT');
      return {contractVersion:selected,revision:result.rows[0].revision,content:selected==='1'?legacy(content):content,extensionDigest:digest(content)};
    });
  }
}
