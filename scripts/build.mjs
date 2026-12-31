import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const dist = path.join(root, 'dist');

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(path.join(dist, 'main'), { recursive: true });
fs.mkdirSync(path.join(dist, 'renderer'), { recursive: true });

await build({
  entryPoints: [path.join(root, 'src/main/main.ts')],
  outfile: path.join(dist, 'main/main.js'),
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  external: ['electron'],
  sourcemap: false,
});

await build({
  entryPoints: [path.join(root, 'src/main/preload.ts')],
  outfile: path.join(dist, 'main/preload.js'),
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  external: ['electron'],
  sourcemap: false,
});

await build({
  entryPoints: [
    path.join(root, 'src/renderer/pet-renderer.ts'),
    path.join(root, 'src/renderer/panel-renderer.ts'),
  ],
  outdir: path.join(dist, 'renderer'),
  bundle: true,
  platform: 'browser',
  target: 'chrome128',
  format: 'iife',
  sourcemap: false,
});

for (const asset of ['pet.html', 'pet.css', 'panel.html', 'panel.css']) {
  fs.copyFileSync(
    path.join(root, 'src/renderer', asset),
    path.join(dist, 'renderer', asset),
  );
}

console.log('Build completed -> dist/');
