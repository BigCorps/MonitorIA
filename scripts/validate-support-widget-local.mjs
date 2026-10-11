/** Component/browser regression only. Not a production or central message test.
 * Uses a read-only snapshot of the public central loader from work/, never a fork.
 * Every browser request stays local or is fulfilled with that snapshot; no paid calls.
 */
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
const require = createRequire(import.meta.url), { build } = require('esbuild');
const { chromium } = require('/opt/codex/runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const root = resolve('.'), out = resolve(root, 'work/support-widget');
const source = process.argv[2];
if (!source || !resolve(source).startsWith(resolve(root, 'work') + '/')) throw new Error('local_observed_loader_required');
const central = await readFile(source, 'utf8');
if (!central.includes('window.BigCorpsSupportEmbed') || !central.includes("https://www.minhai.app")) throw new Error('unexpected_loader_snapshot');
await mkdir(out, { recursive: true });
await writeFile(out+'/navigation.js', `import{useSyncExternalStore}from'react';export function usePathname(){return useSyncExternalStore(cb=>{window.addEventListener('qa:route',cb);return()=>window.removeEventListener('qa:route',cb)},()=>window.qaPath,()=>'/')}`);
await writeFile(out+'/entry.jsx', `import React from'react';import{createRoot}from'react-dom/client';import{ExternalSupportLauncher}from'../../src/components/support/external-support-launcher';window.qaPath=new URLSearchParams(location.search).get('path')||'/';createRoot(document.getElementById('root')).render(<React.StrictMode><ExternalSupportLauncher/></React.StrictMode>);`);
await build({ entryPoints:[out+'/entry.jsx'],bundle:true,outfile:out+'/widget.js',jsx:'automatic',alias:{'next/navigation':out+'/navigation.js'},define:{'process.env.NODE_ENV':'"development"'} });
const server = createServer(async (req,res)=>{
 if(req.url?.startsWith('/widget.js')){res.setHeader('Content-Type','application/javascript');res.end(await readFile(out+'/widget.js'));}
 else if(req.url?.startsWith('/widget.css')){res.setHeader('Content-Type','text/css');res.end(await readFile(out+'/widget.css'));}
 else{res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/widget.css"></head><body style="margin:0"><main><h1>MonitorIA sintético</h1><button data-monitoria-support-open="monitoria">Ajuda</button><p id="preserved">Dashboard sintético preservado</p></main><div id="root"></div><script src="/widget.js"></script></body></html>');}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const port=server.address().port,browser=await chromium.launch({executablePath:'/usr/bin/chromium',headless:true,args:['--no-sandbox']});
const checks=[], observations=[], verify=(name,ok)=>{checks.push({name,passed:ok});if(!ok)throw new Error('browser_check_failed:'+name);};
try {
 for(const size of [{width:390,height:844},{width:1280,height:800}]){
  for(const [path,variant,manual] of [['/','standard',false],['/vip/landing','vip',false],['/dashboard/support','standard',true],['/vip/dashboard/support','vip',true]]){
   const context=await browser.newContext({viewport:size,isMobile:size.width===390,hasTouch:size.width===390});
   let scripts=0,frames=0,external=[];
   await context.route('**/*',async route=>{
    const url=route.request().url();
    if(url.startsWith('http://127.0.0.1:'+port))return route.continue();
    if(url==='https://www.minhai.app/bigcorps-support-embed.js'){scripts++;return route.fulfill({status:200,contentType:'application/javascript',body:central});}
    if(url.startsWith('https://www.minhai.app/suporte-incorporado/')){frames++;observations.push({variant,iframePath:new URL(url).pathname,variantForwarded:new URL(url).searchParams.get('variant')});return route.abort();}
    external.push(new URL(url).origin);return route.abort();
   });
   const page=await context.newPage();
   await page.goto('http://127.0.0.1:'+port+'/?path='+encodeURIComponent(path));
   const label=size.width+':'+path;
   await page.waitForTimeout(150);verify(label+':no_script_before_click',scripts===0);
   const button=manual?page.locator('[data-monitoria-support-open]'):page.getByRole('button',{name:'Abrir suporte do MonitorIA',exact:true});
   if(!manual)verify(label+':initial_color',await button.evaluate(el=>getComputedStyle(el).backgroundColor)===(variant==='vip'?'rgb(212, 175, 55)':'rgb(88, 226, 199)'));
   await button.click();await page.waitForFunction(()=>document.querySelector('#bigcorps-support-embed-root iframe')?.getAttribute('src'));
   await page.waitForTimeout(100);
   verify(label+':one_script_one_iframe',scripts===1&&frames===1&&await page.locator('#bigcorps-support-embed-root').count()===1);
   verify(label+':no_external_navigation',page.url().startsWith('http://127.0.0.1:'+port));
   if(!manual)verify(label+':no_duplicate_launcher_while_open',await page.getByRole('button',{name:'Abrir suporte monitoria',exact:true}).count()===0&&await page.getByRole('button',{name:'Abrir suporte do MonitorIA',exact:true}).count()===0);
   const frame=page.locator('#bigcorps-support-embed-root iframe');
   await frame.evaluate(el=>el.dataset.qaIdentity='original');
   const bounds=await frame.boundingBox();verify(label+':responsive',bounds&&bounds.x>=0&&bounds.y>=0&&bounds.x+bounds.width<=size.width&&bounds.y+bounds.height<=size.height);
   await page.evaluate(()=>window.BigCorpsSupportEmbed.close());
   if(manual)await button.click();else await page.getByRole('button',{name:'Abrir suporte monitoria',exact:true}).click();
   verify(label+':same_iframe_on_reopen',await frame.getAttribute('data-qa-identity')==='original'&&scripts===1&&frames===1);
   await page.evaluate(()=>window.dispatchEvent(new MessageEvent('message',{origin:'https://evil.invalid',source:window,data:{type:'bigcorps-support:close'}})));
   verify(label+':foreign_message_ignored',await frame.isVisible());
   const preserved=await page.locator('#preserved').textContent();
   verify(label+':dashboard_intact',preserved==='Dashboard sintético preservado'&&external.length===0);
   await page.evaluate(()=>{window.qaPath='/dashboard/cameras';window.dispatchEvent(new Event('qa:route'));});
   await page.waitForFunction(()=>!document.querySelector('#bigcorps-support-embed-root'));
   verify(label+':private_navigation_disposes_widget',await page.getByRole('button',{name:'Abrir suporte do MonitorIA',exact:true}).count()===0);
   await context.close();
  }
 }
 const report={componentOnly:true,productionTest:false,centralMessageCalls:0,observedLoaderSha256:createHash('sha256').update(central).digest('hex'),checks,observations,limitations:['public loader snapshot + actual React component on loopback; not live HTTPS','Chromium emulation is not a physical Chrome Android device','no iframe content, message transport, internal gold theme, WhatsApp or human handoff tested','published loader does not forward variant; central contract remains a gate']};
 await writeFile(out+'/browser-report.json',JSON.stringify(report,null,2)+'\n');console.log(checks.length+' local component/browser checks passed; production messaging not validated.');
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
