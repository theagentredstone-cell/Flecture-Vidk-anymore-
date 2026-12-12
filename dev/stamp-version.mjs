// Run when publishing: gives every app file a version tag in its address
// (js/session.js -> js/session.js?v=abc1234), so a phone can never mix files
// it saved earlier with new ones. GitHub Pages lets browsers reuse files for
// 10 minutes, which once left Fletcher with a new page but old code.
//
// Usage: node dev/stamp-version.mjs <folder> <version>
// It edits the folder in place, so run it on a copy (CI's checkout, or a temp dir).

import { readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Relative module addresses inside JS: import ... from './x.js',
// export ... from './x.js', import('./x.js'), new URL('./x.js', import.meta.url)
const JS_SPECIFIER = /((?:\bfrom\s*|\bimport\s*\(\s*|new URL\(\s*)['"])(\.{1,2}\/[^'"?]+\.js)(['"])/g;
const HTML_REF = /((?:src|href)=")((?:js|css)\/[^"?]+\.(?:js|css))(")/g;

export function stampFolder(dir, version) {
  const v = encodeURIComponent(version);
  let changed = 0;
  for (const file of walk(dir)) {
    const ext = path.extname(file);
    if (ext !== '.js' && ext !== '.html') continue;
    const before = readFileSync(file, 'utf8');
    let after = ext === '.js'
      ? before.replace(JS_SPECIFIER, `$1$2?v=${v}$3`)
      : before.replace(HTML_REF, `$1$2?v=${v}$3`);
    if (path.basename(file) === 'version.js') after = after.replace("VERSION = 'dev'", `VERSION = '${version.replace(/'/g, '')}'`);
    if (after !== before) {
      writeFileSync(file, after);
      changed++;
    }
  }
  return changed;
}

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else yield p;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [dir, version] = process.argv.slice(2);
  if (!dir || !version) {
    console.error('usage: node dev/stamp-version.mjs <folder> <version>');
    process.exit(1);
  }
  console.log(`stamped ${stampFolder(dir, version)} files with version ${version}`);
}
