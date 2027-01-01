import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const read = name => readFileSync(join(import.meta.dirname,name),'utf8').trim();
const out = process.argv[2];
const feature = process.argv[3] === '--feature';
if (process.argv.length !== (feature ? 4 : 3)) throw new Error('Usage: node prompts.mjs <folder> [--feature]');
mkdirSync(out,{recursive:true});
const reference = {
  lakon: execFileSync(process.execPath,[join(import.meta.dirname,'../../lakon/bin/lakon.js'),'spec',...(feature ? ['--feature'] : [])],{encoding:'utf8'}).trim(),
  ts: read('../../lakon/trials/v07/harness/parts/ts-reference.md'),
};
for (const task of ['reading','lockers']) for (const lang of ['lakon','ts']) {
  const name = task[0].toUpperCase()+task.slice(1);
  const setup = lang==='lakon'
    ? 'Write one Lakon feature file in exactly one fenced lakon block. The following starter is already supplied. Do not repeat it.\n\n'+read('starter.lakon').replace('SCREEN',name)
    : 'Write strict TypeScript in exactly two fenced blocks, ts for server/server.ts then tsx for src/screens.tsx. The navigator mounts your named screen with no parameters. Sign-in and server startup are provided. The only role is member. Do not repeat this supplied server/people.ts.\n\n'+read('people.ts');
  const prompt = [
    'Implement one feature for an existing app with the supplied component library and server runtime. Work alone using only this prompt. No tools, files, search, execution or feedback. Return complete, readable production source only. No explanation, sample data, tests, placeholders or extra features.',
    read(task+'.md'), setup, reference[lang],
  ].join('\n\n')+'\n';
  writeFileSync(join(out,task+'-'+lang+'.md'),prompt);
}
