import { build } from 'esbuild'
import { readFile } from 'node:fs/promises'

const { name } = JSON.parse(await readFile(new URL('package.json', import.meta.url), 'utf8'))
await build({
  entryPoints: ['src/client/index.tsx'],
  outfile: 'lib/client.js',
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  jsx: 'automatic',
  external: [
    'react',
    'react/jsx-runtime',
    '@deepseek-ai/cordis',
    'zod',
    '@deepseek-ai/dsh-client-ui-primitives/client',
    '@deepseek-ai/dsh-client-ui-slots/client',
  ],
  define: { 'process.env.NODE_ENV': '"production"' },
  banner: {
    js:
      'window.__ModuleLoader__.load({ id: ' +
      JSON.stringify(name) +
      ', factory: (require) => { var module = {exports:{}}; var exports = module.exports;',
  },
  footer: { js: 'return module.exports; } });' },
})
