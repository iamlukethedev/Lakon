// Extract complete first replies from local client logs. Never copy credentials or client metadata.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const feature = process.argv.at(-1) === '--feature';
const study = feature ? join(import.meta.dirname, 'feature') : import.meta.dirname;
const dir = process.argv[2];
const seen = new Set();
const hash = s => createHash('sha256').update(s).digest('hex');
const read = file => readFileSync(file,'utf8');
const results = [];
const models = ['claude-sonnet-5-5','claude-opus-5-5','claude-opus-5-6','gpt-6.1-terra','gpt-6-sol','gpt-6.2-astra','gpt-6.3-astra'];
for (const m of models) for (const task of ['reading','lockers']) for (const side of (feature ? ['lakon'] : ['lakon','ts'])) {
  const key = task+'-'+side;
  const src = join(dir,'sessions',m,key);
  if (!existsSync(join(src,'exit'))) continue;
  assert.equal(read(join(src,'exit')),'0',src);
  const events = read(join(src,'log')).trim().split('\n').map(line=>JSON.parse(line));
  const last = events.at(-1);
  let id, reply;
  if (m.startsWith('claude')) {
    const init = events.find(e=>e.subtype==='init');
    const messages = events.filter(e=>e.type==='assistant').map(e=>e.message);
    assert.equal(last.type,'result');
    assert.equal(last.is_error,false);
    assert.equal(last.num_turns,1);
    assert.deepEqual(init.tools,[]);
    assert.deepEqual(Object.keys(last.modelUsage),[m]);
    assert.ok(messages.every(msg=>msg.model===m && msg.content.every(b=>!b.type.includes('tool'))));
    assert.equal(new Set(messages.map(msg=>msg.id)).size,1);
    reply = messages.flatMap(msg=>msg.content).filter(b=>b.type==='text').map(b=>b.text).join('\n');
    id=init.session_id;
  } else {
    assert.equal(last.type,'turn.completed');
    assert.equal(events.filter(e=>e.type==='turn.started').length,1);
    const messages=events.filter(e=>e.type==='item.completed').map(e=>e.item);
    assert.ok(messages.every(msg=>['agent_message','reasoning'].includes(msg.type)));
    reply=messages.filter(msg=>msg.type==='agent_message').map(msg=>msg.text).join('\n');
    id=events[0].thread_id;
  }
  assert.ok(id && !seen.has(id));
  seen.add(id);
  const files=[...reply.matchAll(/^`{3}([a-z]+)[ \t]*\r?\n([\s\S]*?)^`{3}[ \t]*$/gm)];
  console.log(m,key,files.map(f=>f[1]),reply.length);
  assert.deepEqual(files.map(f=>f[1]),side==='lakon'?['lakon']:['ts','tsx']);
  const out=join(study,'answers',m,task);
  mkdirSync(out,{recursive:true});
  files.forEach((f,i)=>writeFileSync(join(out,side==='lakon'?'feature.lakon':['server.ts','screens.tsx'][i]),f[2]));
  const sourceBlocks=files.map(f=>f[0]).join('\n\n');
  assert.ok(reply.startsWith(sourceBlocks));
  const suffix=reply.slice(sourceBlocks.length);
  results.push({model:m,task,side,...(suffix ? {suffix} : {}),replyHash:hash(reply),promptHash:hash(read(join(dir,'prompts',key+'.md'))),
    entireReplyTokens:(await import('../../tools/node_modules/gpt-tokenizer/esm/encoding/o200k_base.js')).encode(reply).length});
}
if (results.length===(feature ? 14 : 28)) writeFileSync(join(study,'sessions.json'),JSON.stringify({generated:'extract.mjs',results},null,2).replace('{\n  ','{ ')+'\n');
