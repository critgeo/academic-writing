import * as esbuild from 'esbuild';
await esbuild.build({
  entryPoints: ['src/main.js'], bundle: true, format: 'cjs', platform: 'browser', target: 'es2020',
  outfile: 'dist/main.js', minify: process.env.MIN !== "0", legalComments: 'none', logLevel: 'warning',
  external: ['obsidian', '@codemirror/view', '@codemirror/state', '@codemirror/language', 'electron', 'fs', 'path', 'os', 'http', 'child_process'],
  define: { 'process.env.NODE_ENV': '"production"' },
});
