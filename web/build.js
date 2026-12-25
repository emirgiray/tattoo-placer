// Bundles src/ into ../docs/app/js, which GitHub Pages serves as it is.
import { context, build } from 'esbuild';
import { rmSync } from 'node:fs';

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
}
