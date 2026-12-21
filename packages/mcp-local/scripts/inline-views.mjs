// Runs after tsc. `@unisoul-ai/views` is not on npm, so the published package
// cannot import it. This replaces dist/views.js (which tsc emits as a re-export
// of that package) with a bundle that has the parts this server uses inlined:
// the SprintView mapper and check, and the sprint board View HTML. No React:
// the View is already built into one HTML string.
//
// It then checks that nothing in dist still names the package.
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const PACKAGE = '@unisoul-ai/views';
const root = fileURLToPath(new URL('../', import.meta.url));
const dist = join(root, 'dist');

await build({
  entryPoints: [join(root, 'src/views.ts')],
  outfile: join(dist, 'views.js'),
  absWorkingDir: root,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: ['node22'],
  // Everything else stays an import; only the views package is inlined.
  packages: 'external',
  alias: { [PACKAGE]: fileURLToPath(import.meta.resolve(PACKAGE)) },
  allowOverwrite: true,
  legalComments: 'none',
  logLevel: 'warning',
});

// tsc's declarations and source map for views.ts describe the re-export, not
// the bundle. The module is internal, so nothing public needs its types.
for (const file of ['views.d.ts', 'views.d.ts.map', 'views.js.map']) {
  rmSync(join(dist, file), { force: true });
}

const problems = [];
for (const name of readdirSync(dist, { recursive: true })) {
  if (!/\.(js|d\.ts)$/.test(name)) continue;
  const text = readFileSync(join(dist, name), 'utf8');
  if (name !== 'views.js' && text.includes(PACKAGE)) {
    problems.push(`dist/${name} names ${PACKAGE}`);
  }
  if (/\bfrom\s+['"]@unisoul-ai\/views['"]|\bimport\(\s*['"]@unisoul-ai\/views['"]/.test(text)) {
    problems.push(`dist/${name} imports ${PACKAGE}`);
  }
  if (name.endsWith('.d.ts') && /['"]\.\/views\.js['"]/.test(text)) {
    problems.push(`dist/${name} uses types from views.ts, which has no declarations`);
  }
}
const bundle = readFileSync(join(dist, 'views.js'), 'utf8');
if (/^\s*import\s/m.test(bundle)) problems.push('dist/views.js still has an import');
if (problems.length > 0) {
  throw new Error(`${PACKAGE} was not fully inlined:\n  ${problems.join('\n  ')}`);
}
