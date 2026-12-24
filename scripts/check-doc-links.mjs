// Fails on a broken relative link in a tracked *.md file (the target file or folder must exist; anchors and external URLs
// are not checked). `npm run check:docs`.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const files = execFileSync('git', ['ls-files', '-z', '--', '*.md'], { encoding: 'utf8' }).split('\0').filter(Boolean);

// `[text](target "title")`, `[text](<target>)` and `[label]: target`.
const patterns = [/\]\(\s*(<[^>]*>|[^)\s]+)[^)]*\)/g, /^\s*\[[^\]^]+\]:\s+(<[^>]*>|\S+)/g];

const problems = [];
let checked = 0;
for (const file of files.filter((name) => existsSync(name))) {
  let fence = null;
  readFileSync(file, 'utf8').split('\n').forEach((line, index) => {
    const marker = /^\s*(```|~~~)/.exec(line)?.[1];
    if (marker) fence = fence === null ? marker : fence === marker ? null : fence;
    if (marker || fence !== null) return;
    const prose = line.replace(/`[^`]*`/g, '``');
    for (const pattern of patterns) {
      for (const [, raw] of prose.matchAll(pattern)) {
        const target = raw.replace(/^<|>$/g, '');
        if (/^([a-z][a-z0-9+.-]*:|#|\/\/)/i.test(target)) continue;
        const path = decodeURI(target.split(/[?#]/)[0]);
        checked += 1;
        // A leading "/" is relative to the repository root, as on GitHub.
        if (!existsSync(path.startsWith('/') ? `.${path}` : join(dirname(file), path))) problems.push(`${file}:${index + 1}: ${target}`);
      }
    }
  });
}

if (problems.length > 0) {
  console.error(`Broken relative links:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(`Doc links OK (${checked} relative links in ${files.length} files).`);
