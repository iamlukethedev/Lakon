// Export only the public pages, their static assets and the two fictional app views.
import { mkdirSync, mkdtempSync, copyFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

const base = resolve(process.argv[2]);
const out = mkdtempSync(join(tmpdir(),'tally-sites-'));
const write = (name,content) => writeFileSync(join(out,name),content);
const labels = { lakon: 'Lakon', react: 'React Native + TypeScript' };
const css = `*{box-sizing:border-box}body{margin:0;background:#f1f8f6;color:#162d28;font:17px/1.55 system-ui,sans-serif}main{max-width:960px;margin:auto;padding:5vw 24px}h1{font-size:clamp(34px,6vw,62px);letter-spacing:-.05em;line-height:1.05;margin:.6em 0 .35em}p{color:#486560;max-width:56ch}a{color:#156350;font-weight:650}nav{display:flex;flex-wrap:wrap;gap:16px;margin-top:32px}nav a{border-radius:30px;background:#176655;color:white;padding:13px 24px;text-decoration:none}section{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));gap:32px;margin-top:32px}img{width:100%;max-width:360px;border-radius:24px;box-shadow:0 8px 28px #15352c14}strong{color:#176655;letter-spacing:.08em;font-size:14px}`;
const html = (title,body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · Tally</title><style>${css}</style></head><body><main>${body}</main></body></html>`;
write('index.html',html('Two builds',`<strong>TALLY / TWO BUILDS</strong><h1>One tracker, two versions.</h1><p>Explore the same budget, subscriptions and spending charts built two ways. Both previews use fictional data.</p><nav>${Object.entries(labels).map(([key,title])=>`<a href="/${key}">Explore ${title}</a>`).join('')}</nav><section><img alt="Monthly spending" src="/lakon/overview.png"><img alt="Six months of spending" src="/react/trends.png"></section>`));
write('vercel.json',JSON.stringify({
  cleanUrls:true, trailingSlash:false,framework:null,
  headers:[{source:'/(.*)',headers:[
    {key:'X-Content-Type-Options',value:'nosniff'},
    {key:'Referrer-Policy',value:'no-referrer'},
    {key:'Content-Security-Policy',value:"default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"},
  ]}],
},null,2));
for (const [key,title] of Object.entries(labels)) {
  const dir = join(base,key,'server');
  const { config } = await import(join(dir,'main.ts'));
  const { createApp } = await import(join(dir,'runtime/index.ts'));
  const app = createApp({ ...config, db: ':memory:', host:'127.0.0.1', auth:{secret:randomUUID()}, sendEmail:()=>{ throw new Error('Mail disabled during export'); }, pollMs:0 });
  try {
    const {url} = await app.listen(0);
    mkdirSync(join(out,key,'_site'),{recursive:true});
    const get = async path => {
      const r = await fetch(url+path,{redirect:'error'});
      assert.equal(r.status,200);
      return r;
    };
    const assets = new Set();
    function prefix(text) {
      return text.replaceAll(/\/_site\/(site-[\w-]+\.(?:svg|js|css|woff2))/g, (_,file) => {
        assets.add(file);
        return '/'+key+'/_site/'+file;
      });
    }
    for (const page of ['/', '/guide']) {
      const source = await (await get(page)).text();
      const result = prefix(source).replaceAll('href="/"',`href="/${key}"`)
        .replaceAll('href="/guide"',`href="/${key}/guide"`)
        .replaceAll('href="/app"',`href="/${key}/tour"`)
        .replaceAll('Open Tally','Preview Tally')
        .replace('</div></footer>',`<a href="/">Compare both builds</a></div></footer>`);
      assert.ok(result.includes(`href="/${key}/tour"`));
      assert.doesNotMatch(result,/localhost|127\.0\.0\.1|\/_api\//);
      write(page==='/' ? key+'/index.html' : key+'/guide.html',result);
    }
    for (const asset of assets) {
      const response = await get('/_site/'+asset);
      write(key+'/_site/'+asset,asset.endsWith('.css') ? prefix(await response.text()) : Buffer.from(await response.arrayBuffer()));
    }
    for (const view of ['overview','trends']) copyFileSync(join(import.meta.dirname,'pictures',key+'-'+view+'.png'),join(out,key,view+'.png'));
    write(key+'/tour.html',html(title,`<a href="/${key}">← Tally</a><h1>Inside Tally</h1><p>${title} · Screenshots with fictional data. The public preview has no sign-in or uploads.</p><section><img src="/${key}/overview.png" alt="A$104.20 spent this month"><img src="/${key}/trends.png" alt="Monthly and category charts"></section><nav><a href="/${key}/guide">Read the guide</a><a href="/">Compare builds</a></nav>`));
  } finally {
    await app.close();
  }
}
console.log(out);
