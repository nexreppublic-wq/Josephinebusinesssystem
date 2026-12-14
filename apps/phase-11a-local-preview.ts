// Apply additive migrations only. Do not reseed or rewrite approved configuration.
import {openDevelopmentDatabase} from '../database/dev/context.js';
import {applyDevelopmentMigrations} from '../database/dev/migration-runner.js';
import {createDashboardServer} from './dashboard/server.js';
const db=await openDevelopmentDatabase();
const tables=['agent_registry','company_brains','company_brain_versions','company_brain_entries','deployment_configuration','provider_usage_records','provider_usage_reconciliation_issues'];
const snapshot=async()=>{const result:Record<string,string>={};for(const table of tables)result[table]=JSON.stringify((await db.query(`SELECT row_to_json(t) AS value FROM ${table} t ORDER BY row_to_json(t)::text`)).rows);return result;};
const before=await snapshot();
console.log('Phase 11A migrations:',await applyDevelopmentMigrations(db));
if(JSON.stringify(before)!==JSON.stringify(await snapshot())){await db.close();throw new Error('Protected data changed; preview aborted.');}
const server=createDashboardServer(db);server.listen(3000,'127.0.0.1',()=>console.log('Protected configuration and usage unchanged. Dashboard: http://localhost:3000/#/content-library'));
const stop=()=>server.close(()=>void db.close().finally(()=>process.exit(0)));process.on('SIGTERM',stop);process.on('SIGINT',stop);
