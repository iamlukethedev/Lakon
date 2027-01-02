// Run from the repository root with node showcase/stockroom/prompts.mjs <output folder>.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
const read = file => readFileSync(join(import.meta.dirname,file),'utf8').trim();
const out = process.argv[2];
mkdirSync(out,{recursive:true});
for (const side of ['lakon','ts']) {
  const setup = side==='lakon'
    ? 'Write one Lakon source file in one fenced lakon block. The following starter is supplied. Do not repeat it.\n\n'+read('../token-study/starter.lakon').replace('Library','Stockroom').replace('SCREEN','Dashboard')
    : 'Write strict TypeScript in exactly two fenced blocks, ts for server/server.ts then tsx for src/screens.tsx. The navigator registers your five named screen components and starts on Dashboard. The only role is member. Do not repeat this supplied server/people.ts.\n\n'+read('../token-study/people.ts');
  const guide = side==='lakon' ? execFileSync(process.execPath,[join(import.meta.dirname,'../../lakon/bin/lakon.js'),'spec'],{encoding:'utf8'}).trim() : read('../../lakon/trials/v07/harness/parts/ts-reference.md');
  const prompt = ['Implement the complete app below using the supplied component library and server runtime. Work alone from this prompt. No tools, files, search, execution or feedback. Return only complete, readable source code. No explanation, sample data, tests or placeholders.',read('BRIEF.md'),setup,guide].join('\n\n')+'\n';
  writeFileSync(join(out,'stockroom-'+side+'.md'),prompt);
}
