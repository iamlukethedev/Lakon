// Use the frozen prompts and complete first-answer files. Count each file separately.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { encode } from '../../tools/node_modules/gpt-tokenizer/esm/encoding/o200k_base.js';

const feature = process.argv.at(-1) === '--feature';
const here = feature ? join(import.meta.dirname, 'feature') : import.meta.dirname;
const read = path => readFileSync(join(here,path),'utf8');
const hash = text => createHash('sha256').update(text).digest('hex');
const records = JSON.parse(read('sessions.json')).results;
assert.equal(records.length, feature ? 14 : 28);
assert.equal(new Set(records.map(r=>[r.model,r.task,r.side].join('/'))).size, records.length);
const csv=['model,task,side,prompt,source,whole_reply,prompt_plus_reply,generated_by'];
for (const {model,task,side,promptHash,replyHash,suffix,entireReplyTokens} of records) {
  const prompt = readFileSync(join(process.argv[2],task+'-'+side+'.md'),'utf8');
  assert.equal(hash(prompt),promptHash);
  const files = side==='lakon' ? ['feature.lakon'] : ['server.ts','screens.tsx'];
  const code = files.map(file=>read(join('answers',model,task,file)));
  const source = code.reduce((sum,text)=>sum+encode(text).length,0);
  const fence = String.fromCharCode(96).repeat(3);
  const reply = code.map((text,i)=>fence+(i ? 'tsx' : side)+'\n'+text+fence).join('\n\n')+(suffix??'');
  assert.equal(hash(reply),replyHash);
  assert.equal(encode(reply).length,entireReplyTokens);
  const input = encode(prompt).length;
  csv.push([model,task,side,input,source,entireReplyTokens,input+entireReplyTokens,'count.mjs'].join(','));
}
writeFileSync(join(here,'tokens.csv'),csv.join('\n')+'\n');
