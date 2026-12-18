import fs from 'node:fs';
import path from 'node:path';

const root = path.join(import.meta.dir, '..');
const dist = path.join(root, 'dist');
const client = path.join(root, 'src', 'client');

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });

const result = await Bun.build({
  entrypoints: [path.join(client, 'main.tsx')],
  outdir: dist,
  target: 'browser',
  minify: true,
  sourcemap: 'none',
  naming: {
    entry: '[name].[ext]',
    chunk: 'chunk-[hash].[ext]',
    asset: 'assets/[name]-[hash].[ext]',
  },
  define: {
    'process.env.NODE_ENV': '"production"',
  },
});

if (!result.success) {
  console.error('Client build failed:');
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

const publicDir = path.join(root, 'public');
if (fs.existsSync(publicDir)) {
  for (const entry of fs.readdirSync(publicDir)) {
    fs.copyFileSync(path.join(publicDir, entry), path.join(dist, entry));
  }
}
fs.copyFileSync(path.join(root, 'index.html'), path.join(dist, 'index.html'));

const outputs = result.outputs.map((o) => path.relative(dist, o.path));
console.log('Built client:', outputs.join(', '));
for (const required of ['main.js', 'main.css', 'index.html']) {
  if (!fs.existsSync(path.join(dist, required))) {
    console.error(`Expected dist/${required} was not produced.`);
    process.exit(1);
  }
}
