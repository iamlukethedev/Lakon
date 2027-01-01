// Check the saved first answers in scratch folders without editing their source.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, symlinkSync, copyFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { compile } from '../../lakon/src/compile.ts';
import { sharedRuntime, writeServer } from '../../lakon/test/server-support.ts';

const feature = process.argv.at(-1) === '--feature';
const study = feature ? join(import.meta.dirname, 'feature') : import.meta.dirname;
const here = import.meta.dirname;
const root = resolve(here,'../..');
const read = name => readFileSync(join(here,name),'utf8');
const results = JSON.parse(readFileSync(join(study,'sessions.json'),'utf8')).results;
const base = mkdtempSync(join(tmpdir(),'feature-check-'));
const runtime = sharedRuntime(base);
const modules = join(root,'app/node_modules');
const given = join(root,'lakon/trials/v07/harness/given/ts');
symlinkSync(modules,join(base,'node_modules'));
const files = {client:[], server:[]};
for (const r of results) {
  const {model,task,side} = r;
  const dir = join(base,model,task,side);
  const src = join(dir,'src'), server = join(dir,'server');
  const answer = join(study,'answers',model,task);
  const name = task[0].toUpperCase()+task.slice(1);
  mkdirSync(src,{recursive:true});
  for (const folder of ['ui','shared']) symlinkSync(join(root,'app/src',folder),join(src,folder));
  if (side==='lakon') {
    const output = compile([
      {file:'starter.lakon',text:read('starter.lakon').replace('SCREEN',name)},
      {file:'feature.lakon',text:readFileSync(join(answer,'feature.lakon'),'utf8')},
    ]);
    if (output.diagnostics.length) {
      r.compile=false;
      console.log(model,task,output.diagnostics.map(d=>d.message));
      continue;
    }
    const folder = join(src,'lakon/generated');
    mkdirSync(folder,{recursive:true});
    for (const f of ['shell.tsx','linking.ts','runtime.tsx','pure.ts','session.tsx'])
      symlinkSync(join(root,'app/src/lakon',f),join(src,'lakon',f));
    for (const [file,text] of output.files) writeFileSync(join(folder,file),text);
    writeServer(server,runtime,output.server);
  } else {
    symlinkSync(join(root,'app/src/lakon'),join(src,'app'));
    mkdirSync(join(src,'lakon'));
    symlinkSync(join(root,'app/src/lakon/pure.ts'),join(src,'lakon/pure.ts'));
    copyFileSync(join(answer,'screens.tsx'),join(src,'screens.tsx'));
    writeFileSync(join(src,'mount.tsx'),`import { ${name} } from './screens'; export const mounted = <${name} />;\n`);
    writeServer(server,runtime,new Map());
    copyFileSync(join(answer,'server.ts'),join(server,'server.ts'));
    copyFileSync(join(here,'people.ts'),join(server,'people.ts'));
    for (const file of ['dates.ts','main.ts']) copyFileSync(join(given,file),join(server,file));
  }
  files.client.push(model+'/'+task+'/'+side+'/src/'+(side==='ts'?'*.tsx':'lakon/generated/*'));
  files.server.push(model+'/'+task+'/'+side+'/server/*.ts');
  r.compile=true;
}
for (const part of ['client','server']) {
  const config = {
    extends: part==='client'?join(root,'app/tsconfig.json'):join(root,'lakon/tsconfig.json'),
    compilerOptions: { strict:true, noEmit:true, noUnusedLocals:false, typeRoots:[join(modules,'@types')] },
    include:files[part],
  };
  writeFileSync(join(base,'tsconfig.json'),JSON.stringify(config));
  const run = spawnSync(process.execPath,[join(modules,'typescript/bin/tsc'),'-p','.', '--pretty','false','--listFiles'],{cwd:base,encoding:'utf8',maxBuffer:16000000});
  const errors = run.stdout.split('\n').filter(line=>line.includes('error TS'));
  assert.ok(run.status===0 || (run.status===2 && errors.length),run.stderr+run.stdout.slice(0,500));
  for (const r of results.filter(r=>r.compile)) {
    const prefix = [r.model,r.task,r.side,''].join('/');
    assert.ok(run.stdout.includes(base+'/'+prefix),prefix);
    r[part]=!errors.some(line=>line.startsWith(prefix));
  }
  for (const error of errors) {
    console.log(error);
    assert.ok(results.some(r=>error.startsWith([r.model,r.task,r.side,''].join('/'))),error);
  }
}
async function verify(dir,task) {
  const {config} = await import(join(dir,'main.ts'));
  const {createApp} = await import(join(dir,'runtime/index.ts'));
  const app = createApp({...config, db:':memory:', auth:{dev:true}, devHeaders:true, pollMs:0, log:()=>{}});
  try {
    const {url}=await app.listen(0);
    const call = async (user, suffix='',status=200) => {
      const headers=user?{'x-role':'member','x-user':user}:{};
      const reply=await fetch(url+'/_api/'+task+suffix,{method:suffix?'POST':'GET',headers});
      const text=await reply.text();
      if (status) assert.equal(reply.status,status,text);
      return { status:reply.status, body:text?JSON.parse(text):null };
    };
    const table=config.tables.find(t=>t.name===(task==='reading'?'books':'lockers'));
    const add = data => app.data(db=>db.add(table,data)).id;
    await call(null,'',401);
    assert.deepEqual((await call('a')).body,[]);
    if (task==='reading') {
      const book = (owner,title,pages,readPages)=>add({owner,title,pages,readPages});
      const z=book('a','Zebra',40,35), a=book('a','apple',9,4), b=book('a','Bee',10,9);
      book('a','Done',5,5);
      book('b','Private',9,0);
      assert.deepEqual((await call('a')).body,[{id:b,title:'Bee',left:1},{id:a,title:'apple',left:5},{id:z,title:'Zebra',left:5}]);
    } else {
      const z=add({label:'Z',takenBy:null}), a=add({label:'A',takenBy:null}), busy=add({label:'B',takenBy:'b'});
      const claim=(user,id,status)=>call(user,'/'+id+'/claim',status);
      await claim(null,a,401);
      await claim('a','missing',404);
      assert.match(JSON.stringify((await claim('a',busy,409)).body),/Already taken/);
      assert.deepEqual((await call('a')).body,[{id:a,label:'A'},{id:z,label:'Z'}]);
      const both=await Promise.all(['a','b'].map(u=>claim(u,a,0)));
      assert.deepEqual(both.map(r=>r.status).sort(),[200,409]);
      assert.deepEqual(both.find(r=>r.status===200).body,{id:a});
      assert.match(JSON.stringify(both.find(r=>r.status===409).body),/Already taken/);
      assert.equal(app.data(db=>db.load(table,a)).takenBy,both[0].status===200?'a':'b');
      assert.deepEqual((await call('b')).body,[{id:z,label:'Z'}]);
    }
  } finally { await app.close(); }
}
const summary=['model,task,side,client_types,server_types,api,generated_by'];
for (const r of results) {
  if (r.compile) {
    try { await verify(join(base,r.model,r.task,r.side,'server'),r.task);r.api=true; }
    catch (error) { console.log(r.model,r.task,r.side,error.message.slice(0,250));r.api=false; }
  }
  summary.push([r.model,r.task,r.side,...[r.client,r.server,r.api].map(v=>v===undefined?'blocked':v?'pass':'fail'),'check.mjs'].join(','));
}
console.log(summary.join('\n'));
writeFileSync(join(study,'checks.csv'),summary.join('\n')+'\n');
