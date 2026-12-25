// Bundles src/ into ../docs/app/js, which GitHub Pages serves as it is.
import { context, build } from 'esbuild';
import { createHash } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';

const options = {
  entryPoints: { app: 'src/main.js' },
  outdir: '../docs/app/js',
  bundle: true,
  splitting: true, // the FBX, OBJ, STL and Draco loaders only download when needed
  format: 'esm',
  minify: true,
  target: 'es2022',
  legalComments: 'eof',
  chunkNames: '[name]-[hash]',
};

rmSync('../docs/app/js', { recursive: true, force: true });
if (process.argv.includes('--serve')) {
  const ctx = await context(options);
  await ctx.watch();
  const { port } = await ctx.serve({ servedir: '../docs', port: 5178 });
  console.log(`http://localhost:${port}/app/`);
} else {
  await build(options);
  // Browsers keep files for a while. A new address for every change stops a new page from running old code.
  for (const page of ['../docs/app/index.html', '../docs/index.html']) {
    const html = readFileSync(page, 'utf8').replace(/(href|src)="([\w./-]+\.(?:css|js))(?:\?v=\w+)?"/g, (_, attribute, path) => {
      const file = readFileSync(new URL(path, new URL(page, import.meta.url)));
      return `${attribute}="${path}?v=${createHash('sha256').update(file).digest('hex').slice(0, 8)}"`;
    });
    writeFileSync(page, html);
  }
}
