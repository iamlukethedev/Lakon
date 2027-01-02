// Check the saved first answers in scratch folders without editing their source.
import assert from 'node:assert/strict';
import { rmSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync, symlinkSync, copyFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { compile } from '../../lakon/src/compile.ts';
import { sharedRuntime, writeServer } from '../../lakon/test/server-support.ts';

const here = import.meta.dirname;
const root = resolve(here,'../..');
const read = name => readFileSync(join(here,name),'utf8');
const results = JSON.parse(readFileSync(join(here,'sessions.json'),'utf8')).results;
assert.equal(results.length,14);
const base = mkdtempSync(join(tmpdir(),'stockroom-'));
process.on('exit', () => rmSync(base,{recursive:true,force:true}));
const runtime = sharedRuntime(base);
const modules = join(root,'app/node_modules');
const given = join(root,'lakon/trials/v07/harness/given/ts');
symlinkSync(modules,join(base,'node_modules'));
const files = {client:[], server:[]};
for (const r of results) {
  const {model,task,side} = r;
  const dir = join(base,model,task,side);
  const src = join(dir,'src'), server = join(dir,'server');
  const answer = join(here,'answers',model);
  mkdirSync(src,{recursive:true});
  for (const folder of ['ui','shared']) symlinkSync(join(root,'app/src',folder),join(src,folder));
  if (side==='lakon') {
    const output = compile([
      {file:'starter.lakon',text:read('../token-study/starter.lakon').replace('Library','Stockroom').replace('SCREEN','Dashboard')},
      {file:'stockroom.lakon',text:readFileSync(join(answer,'stockroom.lakon'),'utf8')},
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
    writeFileSync(join(src,'mount.tsx'),`// Generated for the Stockroom type checks.
import { Dashboard, Detail, Restock, NewProduct, History } from './screens';
const navigation = {navigate(_name: string, _params?: object){}, goBack(){}, setOptions(_opts: object){}};
const props = {navigation, route:{params:{id:'test'}}};
export const mounted = [<Dashboard {...props}/>,<NewProduct {...props}/>,<Detail {...props}/>,<Restock {...props}/>,<History {...props}/>];\n`);
    writeServer(server,runtime,new Map());
    copyFileSync(join(answer,'server.ts'),join(server,'server.ts'));
    copyFileSync(join(here,'../token-study/people.ts'),join(server,'people.ts'));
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
// Every check uses an isolated database. No server runs outside localhost.
async function verify(dir) {
  const {config} = await import(join(dir,'main.ts'));
  const {createApp} = await import(join(dir,'runtime/index.ts'));
  const app = createApp({...config, db:':memory:', auth:{dev:true}, devHeaders:true, pollMs:0, log:()=>{}});
  try {
    const {url}=await app.listen(0);
    const members = Object.fromEntries(['a','b'].map(key => [key, app.data(db =>
      db.add(config.users.table, {email:key+'@example.com',role:'member'})).id]));
    const call = async (user, path, data, status=200) => {
      const headers = user ? {'x-role':'member','x-user':members[user]} : {};
      if (data) headers['content-type']='application/json';
      const reply=await fetch(url+'/_api/'+path,{method:data?'POST':'GET',headers,body:data ? JSON.stringify(data) : undefined});
      const text=await reply.text();
      if (status) assert.equal(reply.status,status,path+' '+text);
      return {status:reply.status,body:text?JSON.parse(text):null};
    };
    const get = async path => (await call('a',path)).body;
    const item = { name:'Wrench', category:'tools',quantity:4, minimum:4 };
    const receipt = {kind:'receive',units:3,note:'Batch 8'};
    const issue = {kind:'issue',units:5,note:'Workshop'};
    const products='products', summary='summary', restock='restock';
    await call(null,products,null,401);
    await call(null,products,item,401);
    assert.deepEqual(await get(products),[]);
    assert.deepEqual(await get(summary),{products:0,units:0,low:0});
    assert.deepEqual(await get(restock),[]);
    for (const patch of [{name:''},{name:'w'.repeat(61)},{category:'other'},...['minimum','quantity'].flatMap(k=>[-1,3.5,10001].map(v=>({[k]:v})))])
      await call('a',products,{...item,...patch},400);
    const create = async (fields,user='a') => {
      const {body}=await call(user,products,fields);
      assert.ok(typeof body.id==='string' && body.id);
      assert.deepEqual(body,{...fields,id:body.id});
      return body;
    };
    const first=await create(item);
    await call('a',products,{...item,name:'wRENCH'},409).then(r=>assert.match(JSON.stringify(r.body),/Name taken/));
    const other=await create(item,'b');
    const second=await create({name:'axles',category:'parts',quantity:0,minimum:3});
    const third=await create({name:'Tape',category:'supplies',quantity:10000,minimum:0});
    const detail='products/'+first.id, move=detail+'/move', history=detail+'/history';
    for (const [path,body] of [[summary],[restock],[detail],[history],[move,receipt]]) await call(null,path,body,401);
    for (const id of [other.id,'missing']) {
      const path='products/'+id;
      await call('a',path,null,404);
      await call('a',path+'/history',null,404);
      await call('a',path+'/move',receipt,404);
    }
    assert.deepEqual(await get(products),[second,third,first]);
    assert.deepEqual(await get(summary),{products:3,units:10004,low:2});
    assert.deepEqual(await get(restock),[{...second,needed:4},{...first,needed:1}]);
    assert.deepEqual(await get(detail),first);
    assert.deepEqual(await get(history),[]);
    for (const patch of [{kind:'sell'},{note:''},{note:'x'.repeat(101)},{units:0},{units:1.5},{units:1001}])
      await call('a',move,{...receipt,...patch},400);
    assert.deepEqual((await call('a',move,receipt)).body,{...first,quantity:7});
    assert.deepEqual(await get(restock),[{...second,needed:4}]);
    await new Promise(done=>setTimeout(done,25));
    const race=await Promise.all([1,2].map(()=>call('a',move,issue,0)));
    assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
    assert.match(JSON.stringify(race.find(r=>r.status===409).body),/Insufficient stock/);
    const updated={...first,quantity:2};
    assert.deepEqual(race.find(r=>r.status===200).body,updated);
    assert.deepEqual(await get(detail),updated);
    assert.deepEqual(await get(summary),{products:3,units:10002,low:2});
    const rows=await get(history);
    assert.equal(rows.length,2);
    assert.notEqual(rows[0].id,rows[1].id);
    assert.ok(Date.parse(rows[0].at)>=Date.parse(rows[1].at));
    rows.forEach(({id,at},i)=>{
      assert.ok(typeof id==='string' && id);
      assert.deepEqual(rows[i],{id,at,...(i?receipt:issue)});
    });
    assert.deepEqual(await get('products/'+second.id+'/history'),[]);
    assert.deepEqual((await call('b',products)).body,[other]);
    await call('b',history,null,404);
  } finally { await app.close(); }
}
const summary=['model,side,client_types,server_types,api,generated_by'];
for (const r of results) {
  if (r.compile) {
    try { await verify(join(base,r.model,r.task,r.side,'server'));r.api=true; }
    catch (error) { console.log(r.model,r.side,error.message.slice(0,400));r.api=false; }
  }
  summary.push([r.model,r.side,...[r.client,r.server,r.api].map(v=>v===undefined?'blocked':v?'pass':'fail'),'check.mjs'].join(','));
}
console.log(summary.join('\n'));
writeFileSync(join(here,'checks.csv'),summary.join('\n')+'\n');
assert.ok(results.every(r=>r.client && r.server && r.api), 'An answer failed the Stockroom checks. See checks.csv.');
