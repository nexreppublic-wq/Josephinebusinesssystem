// Regenerates only the checked-in Docker context policy from the current
// Student export manifest. It does not build, deploy, open data or call Git.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dockerIgnore } from './source-build.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const manifestPath = join(root, '.student-export-manifest.json');
const raw = await readFile(manifestPath);
const manifest = JSON.parse(raw);
if (manifest.schemaVersion !== '1.0.0' || !Array.isArray(manifest.files)) throw new Error('STUDENT_SOURCE_MANIFEST_INVALID');
const files = manifest.files.map(({ path, sha256 }) => ({ path, sha256, bytes: 0 }));
files.push({ path: '.student-export-manifest.json', bytes: raw.length,
  sha256: createHash('sha256').update(raw).digest('hex') });
const value = dockerIgnore(files);
await writeFile(join(root, '.dockerignore'), value, 'utf8');
process.stdout.write(`${JSON.stringify({ status: 'PASS', paths: files.length, bytes: Buffer.byteLength(value) })}\n`);
