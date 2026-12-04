'use strict';
// הרצת התוסף בדפדפן אמיתי מול אוצריא מדומה ופלט חתימת פריסה + מדדי ביצועים
// שימוש: node run.js <srcDir> <bookName> [settingsJson] [cols] [--sig-full]
const http=require('http'),fs=require('fs'),path=require('path');
const chromium=require('@sparticuz/chromium').default||require('@sparticuz/chromium');
const puppeteer=require('puppeteer-core');
const {CORPUS,mkBook}=require('./corpus');
const MIME={'.html':'text/html; charset=utf-8','.js':'application/javascript','.json':'application/json','.ttf':'font/ttf','.otf':'font/otf','.txt':'text/plain'};
function serve(dir){return new Promise(res=>{const s=http.createServer((q,r)=>{let p=decodeURIComponent(q.url.split('?')[0]);if(p==='/')p='/index.html';const f=path.join(dir,p);if(!f.startsWith(dir)||!fs.existsSync(f)){r.writeHead(404);r.end();return;}r.writeHead(200,{'Content-Type':MIME[path.extname(f)]||'application/octet-stream'});fs.createReadStream(f).pipe(r);});s.listen(0,'127.0.0.1',()=>res(s));});}
let _exe=null;
async function launch(ud){if(!_exe)_exe=await chromium.executablePath();return puppeteer.launch({executablePath:_exe,userDataDir:ud||undefined,args:[...chromium.args,'--no-sandbox'],headless:'shell',defaultViewport:{width:1500,height:1000}});}
const HOST_INIT=(books)=>{
  window.__books=books;window.__hostCalls={};window.__handlers={};
  window.Otzaria={
    call:async function(method,payload){
      window.__hostCalls[method]=(window.__hostCalls[method]||0)+1;
      switch(method){
        case 'library.getBookContent':{const b=window.__books[payload.bookId]||'';return {success:true,data:b.slice(payload.offset,payload.offset+payload.limit)};}
        case 'library.getBookToc': case 'library.listBookAltStructures': case 'library.getBookProtections': return {success:true,data:[]};
        case 'library.getLinks': return {success:true,data:{links:[]}};
        case 'library.getTree': return {success:true,data:{type:'category',title:'root',children:[]}};
        default: return {success:true,data:null};
      }
    },
    on:function(n,h){window.__handlers[n]=h;},off:function(){},linkify:function(){return 0;}
  };
  if(!window.__keepIdb){try{Object.defineProperty(window,'indexedDB',{value:undefined,configurable:true});}catch(e){}}
};
async function runOne(srcDir,bookName,settings,cols,opts){
  opts=opts||{};
  const spec=CORPUS[bookName];const text=mkBook(spec);
  const server=await serve(srcDir);const port=server.address().port;
  const browser=await launch(opts.userDataDir);
  try{
    const ctx=opts.userDataDir?browser.defaultBrowserContext():await browser.createBrowserContext();const page=await ctx.newPage();
    page.on('pageerror',e=>{if(opts.verbose)console.error('PAGEERR',e.message.slice(0,300));});
    if(opts.keepIdb)await page.evaluateOnNewDocument(()=>{window.__keepIdb=true;});
    await page.evaluateOnNewDocument(HOST_INIT,{b1:text});
    await page.goto('http://127.0.0.1:'+port+'/index.html',{waitUntil:'load'});
    await page.evaluate(()=>new Promise(r=>setTimeout(r,300)));
    if(opts.afterLoad)await page.evaluate(opts.afterLoad);
    const cdp=await page.createCDPSession();await cdp.send('Performance.enable');
    const m0=(await cdp.send('Performance.getMetrics')).metrics;
    if(opts.profile){await cdp.send('Profiler.enable');await cdp.send('Profiler.setSamplingInterval',{interval:200});await cdp.send('Profiler.start');}
    const t0=Date.now();
    let traceInfo=null;
    if(opts.traceAtPages){(async()=>{while(true){await new Promise(r=>setTimeout(r,300));let n=0;try{n=await page.evaluate(()=>document.querySelectorAll('#preview-area > .print-page').length);}catch(e){return;}if(n>=opts.traceAtPages){await page.tracing.start({categories:(opts.traceCats||['devtools.timeline','disabled-by-default-devtools.timeline'])});await new Promise(r=>setTimeout(r,3000));const buf=await page.tracing.stop();traceInfo=JSON.parse(Buffer.from(buf).toString('utf8'));return;}}})();}
    const result=await page.evaluate(async(settings,cols,spec)=>{
      Object.assign(currentSettings,settings||{});
      try{applySettingsToCSS();}catch(e){}
      if(typeof tabs==='undefined')throw new Error('no tabs');
      if(tabs.length===0)openNewBookTab();
      await new Promise(r=>setTimeout(r,100));
      setBookSelection('b1','ספר בדיקה',undefined,'uid1');
      const tab=tabs[activeTabIndex];
      if(cols)tab.cols=String(cols);
      const start=performance.now();let firstPage=null;
      const deadline=Date.now()+280000;
      while(Date.now()<deadline){
        const t=tabs[activeTabIndex];
        if(firstPage===null&&document.querySelector('#preview-area .print-page'))firstPage=performance.now()-start;
        if(t&&t.pagesRendered&&!t.isRendering)break;
        await new Promise(r=>setTimeout(r,20));
      }
      const total=performance.now()-start;
      const t=tabs[activeTabIndex];
      if(!(t&&t.pagesRendered&&!t.isRendering))return {timeout:true,total};
      await new Promise(r=>setTimeout(r,300));
      const fnv=(s)=>{let h=0x811c9dc5;for(let i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,0x01000193)>>>0;}return h.toString(16).padStart(8,'0');};
      const pages=[...document.querySelectorAll('#preview-area .print-page')];
      const rows=pages.map((pg,i)=>{const lines=pg.querySelectorAll('[data-line-idx]');return {i,h:fnv(pg.innerHTML),t:fnv((pg.textContent||'').replace(/\s+/g,' ').trim()),l:lines.length,a:lines.length?lines[0].getAttribute('data-line-idx'):null,z:lines.length?lines[lines.length-1].getAttribute('data-line-idx'):null,fn:pg.querySelectorAll('.page-footnote-line').length};});
      return {pageCount:pages.length,total,firstPage,totalHash:fnv(rows.map(r=>r.h).join('|')),textHash:fnv(rows.map(r=>r.t).join('|')),rows,hostCalls:window.__hostCalls,toc:(t.toc||[]).length,domNodes:document.getElementsByTagName('*').length};
    },settings||{},cols||null,spec);
    if(opts.profile){const {profile}=await cdp.send('Profiler.stop');result.profile=profile;}
    if(opts.collect)result.collected=await page.evaluate(opts.collect);
    if(opts.afterCollect)await opts.afterCollect(page,cdp,result);
    const m1=(await cdp.send('Performance.getMetrics')).metrics;
    const d=(n)=>((m1.find(x=>x.name===n)||{}).value||0)-((m0.find(x=>x.name===n)||{}).value||0);
    result.cpu={script:+d('ScriptDuration').toFixed(3),layout:+d('LayoutDuration').toFixed(3),style:+d('RecalcStyleDuration').toFixed(3),task:+d('TaskDuration').toFixed(3),heapMB:+(((m1.find(x=>x.name==='JSHeapUsedSize')||{}).value||0)/1048576).toFixed(1),wallMs:Date.now()-t0};
    if(traceInfo)result.trace=traceInfo;
    try{const pid=browser.process().pid;const {execSync}=require('child_process');const kids=execSync('pgrep -P '+pid+' ; echo '+pid).toString().split('\n').filter(Boolean);let tot=0;const all=new Set(kids);try{execSync('ps -eo pid,ppid,rss --no-headers').toString().split('\n').forEach(l=>{const [p,pp,rss]=l.trim().split(/\s+/).map(Number);if(all.has(String(pp))||all.has(String(p)))all.add(String(p));});}catch(e){}execSync('ps -eo pid,rss --no-headers').toString().split('\n').forEach(l=>{const [p,rss]=l.trim().split(/\s+/);if(all.has(p))tot+=+rss;});result.rssMB=Math.round(tot/1024);}catch(e){result.rssMB=-1;}
    if(!opts.userDataDir)await ctx.close();
    return result;
  } finally { await browser.close(); server.close(); }
}
module.exports={runOne};
if(require.main===module){
  const [,, srcDir,book,settings,cols,flag]=process.argv;
  runOne(path.resolve(srcDir),book,settings?JSON.parse(settings):{},cols||null,{verbose:true}).then(r=>{
    if(flag!=='--sig-full')delete r.rows;
    console.log(JSON.stringify(r));
  }).catch(e=>{console.error('ERR',e.stack||e.message);process.exit(1);});
}
