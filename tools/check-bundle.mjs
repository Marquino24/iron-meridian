// The single-file preview build (tools/bundle.mjs) must parse as a module:
// the bundler rewrites imports, and a form it doesn't know (step 14's
// `import * as X`) once left the whole preview blank.
//   node tools/check-bundle.mjs
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
execFileSync('node', [join(root, 'tools/bundle.mjs')], { stdio: 'ignore' });
const html = readFileSync(join(root, 'dist/iron-meridian.html'), 'utf8');
const scripts = [...html.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
let failures = 0;
const check = (cond, label) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}`); if (!cond) failures++; };
check(scripts.length === 1, 'the bundle has one module script');
const dir = mkdtempSync(join(tmpdir(), 'im-bundle-'));
try {
  writeFileSync(join(dir, 'bundle.mjs'), scripts[0] ?? '');
  execFileSync('node', ['--check', join(dir, 'bundle.mjs')], { stdio: 'pipe' });
  check(true, `the bundled game parses as a module (${Math.round((scripts[0] ?? '').length / 1024)} KB)`);
} catch (e) {
  check(false, `the bundled game parses as a module: ${String(e.stderr ?? e.message).split('\n').slice(0, 4).join(' ')}`);
} finally { rmSync(dir, { recursive: true, force: true }); }
check(!/^\s*import\s/m.test(scripts[0] ?? '') && !/^\s*export\s/m.test(scripts[0] ?? ''), 'no import/export lines left');
check(!/rel="(manifest|apple-touch-startup-image)"/.test(html), 'no installable-app links (the host has no such files)');
check(/__IM_PREVIEW__ = true/.test(html), 'marked as the preview (no service worker, demo sign-in)');
console.log(failures ? `${failures} failure(s)` : 'all bundle checks passed');
process.exit(failures ? 1 : 0);
