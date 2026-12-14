import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { loadLicensePolicy } from '../../student-license.mjs';
import { DeploymentError } from './config.mjs';

export async function requireLicensedStudentDistribution(appRoot) {
  let marker;
  try { marker = await lstat(join(appRoot, '.student-clean-export-root')); }
  catch { throw new DeploymentError('LICENSED_CLEAN_EXPORT_REQUIRED'); }
  if (!marker.isFile() || !loadLicensePolicy(appRoot).required) throw new DeploymentError('LICENSED_CLEAN_EXPORT_REQUIRED');
}
