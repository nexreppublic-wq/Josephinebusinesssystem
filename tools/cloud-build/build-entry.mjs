// Packaging bridge for GitHub source builds. No Git, application or cloud calls.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { seal, verify } from './source-build.mjs';
export function prepareBuild(root, railwayCommit = '', explicitCommit = '', coreSHA256 = '', handoffManifestSHA256 = '') {
  if (coreSHA256 || handoffManifestSHA256) {
    if (railwayCommit || explicitCommit) throw Error('SOURCE_IDENTITY_MODES_CONFLICT');
    seal(root, { kind: 'OWNER_INTERNAL_FROZEN_CORE', coreSHA256, handoffManifestSHA256 });
    return verify(root);
  }
  if (railwayCommit && explicitCommit && railwayCommit !== explicitCommit) throw Error('SOURCE_COMMIT_CONFLICT');
  const commit = railwayCommit || explicitCommit;
  if (!/^[a-f0-9]{40}$/.test(commit) || /^0{40}$/.test(commit)) throw Error('EXACT_BUILD_COMMIT_REQUIRED');
  seal(root, commit); return verify(root);
}
export function prepareContext(root) {
  // Only prepares context before the student's commit. Not a real Git revision.
  seal(root, '0'.repeat(40));
  return { status: 'CONTEXT_PREPARED_BEFORE_COMMIT_ONLY', deployAuthorized: false, publishAuthorized: false };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [command, root, railwayCommit, explicitCommit, coreSHA256, handoffManifestSHA256] = process.argv.slice(2);
    if (!root || !['context', 'build'].includes(command)) throw Error('BUILD_ENTRY_COMMAND_INVALID');
    console.log(JSON.stringify(command === 'context' ? prepareContext(path.resolve(root)) : prepareBuild(path.resolve(root), railwayCommit, explicitCommit, coreSHA256, handoffManifestSHA256)));
  } catch (error) {
    console.error(/^[A-Z0-9_]+$/.test(error.message) ? error.message : 'BUILD_ENTRY_FAILED'); process.exitCode = 1;
  }
}
