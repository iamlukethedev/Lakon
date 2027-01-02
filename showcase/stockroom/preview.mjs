// Run a saved answer in Chrome with a fresh in-memory database.
import { cpSync, mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { compile } from '../../lakon/src/compile.ts';
import { sharedRuntime, writeServer } from '../../lakon/test/server-support.ts';

const here = import.meta.dirname;
const root = resolve(here,'../..');
const [model,side] = process.argv.slice(2);
const read = file => readFileSync(join(here,file),'utf8');
const results = JSON.parse(read('sessions.json')).results;
if (!results.some(row=>row.model===model && row.side===side)) {
  throw Error('Choose a saved answer, for example node showcase/stockroom/preview.mjs claude-sonnet-5-5 lakon');
}
const answer = join(here,'answers',model);
const cwd = mkdtempSync(join(tmpdir(),'stockroom-preview-'));
const modules = join(root,'app/node_modules');
const src = join(cwd,'src');
const server = join(cwd,'server');
const runtime = sharedRuntime(cwd);
for (const folder of ['ui','shared','lakon']) {
  cpSync(join(root,'app/src',folder),join(src,folder),{
    recursive:true,filter:file=>!['generated','_helpdesk','_clock','_served','_behaviour'].includes(file.split(/[\\/]/).at(-1)),
  });
}
symlinkSync(modules,join(cwd,'node_modules'),'dir');
cpSync(join(root,'app/package.json'),join(cwd,'package.json'));
cpSync(join(root,'lakon/template/index.ts'),join(cwd,'index.ts'));
writeFileSync(join(cwd,'app.json'),JSON.stringify({expo:{name:'Stockroom',slug:'stockroom',web:{bundler:'metro'}}}));
if (side==='lakon') {
  const starter = read('../token-study/starter.lakon').replace('Library','Stockroom').replace('SCREEN','Dashboard');
  const result = compile([{file:'starter.lakon',text:starter},{file:'stockroom.lakon',text:readFileSync(join(answer,'stockroom.lakon'),'utf8')}]);
  if (result.diagnostics.length) throw Error(result.diagnostics.map(d=>d.message).join('\n'));
  const generated = join(src,'lakon/generated');
  mkdirSync(generated,{recursive:true});
  for (const [file,text] of result.files) writeFileSync(join(generated,file),text);
  writeServer(server,runtime,result.server);
  writeFileSync(join(cwd,'App.tsx'),"// Generated for the Stockroom preview.\nexport {default} from './src/lakon/generated/_app';\n");
} else {
  writeServer(server,runtime,new Map());
  const given = join(root,'lakon/trials/v07/harness/given/ts');
  for (const file of ['main.ts','dates.ts']) cpSync(join(given,file),join(server,file));
  cpSync(join(here,'../token-study/people.ts'),join(server,'people.ts'));
  cpSync(join(answer,'server.ts'),join(server,'server.ts'));
  cpSync(join(answer,'screens.tsx'),join(src,'screens.tsx'));
  mkdirSync(join(src,'app'));
  writeFileSync(join(src,'app/session.tsx'),"// Generated for the Stockroom preview.\nexport * from '../lakon/session';\n");
  writeFileSync(join(cwd,'App.tsx'),`// Generated for the Stockroom preview.
import { LakonApp } from './src/lakon/shell';
import * as screens from './src/screens';
const pages = ['Dashboard','NewProduct','Restock','Detail','History'].map(name=>({
  name, title:name, component:screens[name], params:['Detail','History'].includes(name)?['id']:[],
}));
export default function App() {
  return <LakonApp name="Stockroom" roles={['member']} home="Dashboard" screens={pages}/>;
}
`);
}
execFileSync(join(modules,'.bin/expo'),['export','--platform','web','--max-workers','2'],{
  cwd,env:{...process.env,CI:'1',EXPO_OFFLINE:'1',EXPO_NO_TELEMETRY:'1'},stdio:'inherit',
});
const {config} = await import(join(server,'main.ts'));
const {createApp} = await import(join(server,'runtime/index.ts'));
const app = createApp({...config,db:':memory:',web:join(cwd,'dist'),auth:{dev:true}});
app.data(db=>db.add(config.users.table,{email:'member@example.com',role:'member'}));
const {url} = await app.listen(0);
console.log(`Open ${url} and enter member@example.com. The code will print here. Ctrl+C stops the preview.`);
