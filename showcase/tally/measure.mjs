import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { encode } from '../../tools/node_modules/gpt-tokenizer/esm/encoding/o200k_base.js';

const groups = {
  'Lakon app': ['Tally.lakon'],
  'TypeScript app': ['react/_app.tsx', 'react/main.ts'],
  'Lakon website': ['Site.lakon'],
  'TypeScript website': ['react/site.ts'],
};
for (const [name, files] of Object.entries(groups)) {
  const texts = files.map(file => readFileSync(join(import.meta.dirname, file), 'utf8'));
  const sum = f => texts.reduce((n, text) => n + f(text), 0);
  console.log(name, { tokens: sum(text => encode(text).length), lines: sum(text => text.split('\n').filter(line => line.trim()).length) });
}
if (process.argv[2]) for (const version of ['lakon','react']) {
  const dir = join(process.argv[2], version, 'server/web/_expo/static/js/web');
  console.log(version, 'web JS bytes', readdirSync(dir).filter(f => f.endsWith('.js')).reduce((n,f) => n + statSync(join(dir,f)).size, 0));
}
