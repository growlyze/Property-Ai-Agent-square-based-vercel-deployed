/**
 * Compile the backend for the Vercel serverless function.
 *
 * The codebase runs under ts-node with `transpileOnly`, so it is not clean under
 * `tsc`. esbuild transpiles each file 1:1 (no type checking, no bundling) into
 * backend/dist-vercel, keeping the src/ layout so relative paths (`../uploads`,
 * JSON imports) still resolve. node_modules stay external; Vercel's file tracer
 * picks up only what `api/index.js` actually requires.
 *
 * Usage: node backend/scripts/build-vercel.js
 */
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const root = path.resolve(__dirname, '..');
const srcDir = path.join(root, 'src');
const outDir = path.join(root, 'dist-vercel');

const SKIP_DIRS = new Set(['__tests__', '__mocks__', 'predictive-analytics', 'cv', 'nlp']);
const isTestFile = (f) => /\.(test|spec)\.tsx?$/.test(f);

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(full, out);
    } else {
      out.push(full);
    }
  }
  return out;
}

fs.rmSync(outDir, { recursive: true, force: true });

const files = walk(srcDir);
const tsFiles = files.filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.d.ts') && !isTestFile(f));
const assets = files.filter((f) => /\.(json|js|cjs|html|txt|hbs|ejs)$/.test(f) && !isTestFile(f));

esbuild.buildSync({
  entryPoints: tsFiles,
  outdir: outDir,
  outbase: srcDir,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  sourcemap: false,
  logLevel: 'warning',
});

for (const file of assets) {
  const dest = path.join(outDir, path.relative(srcDir, file));
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(file, dest);
}

console.log(`build-vercel: ${tsFiles.length} TypeScript files -> ${path.relative(process.cwd(), outDir)}`);
