const path=require('path');const {runOne}=require('./run');
(async()=>{
  const [,, srcDir,book,cols]=process.argv;
  const r=await runOne(path.resolve(srcDir),book,{}, cols||null,{profile:true});
  const p=r.profile;const nodes=new Map();p.nodes.forEach(n=>nodes.set(n.id,n));
  const self=new Map();const dt=p.timeDeltas;
  for(let i=0;i<p.samples.length;i++){const n=nodes.get(p.samples[i]);const k=n.callFrame.functionName+' '+(n.callFrame.url.split('/').pop())+':'+n.callFrame.lineNumber;self.set(k,(self.get(k)||0)+(dt[i]||0));}
  const tot=[...self.values()].reduce((a,b)=>a+b,0);
  console.log('pages',r.pageCount,'total ms',Math.round(r.total),'sampled ms',Math.round(tot/1000));
  [...self.entries()].sort((a,b)=>b[1]-a[1]).slice(0,22).forEach(([k,v])=>console.log((v/1000).toFixed(0).padStart(7),'ms ',(100*v/tot).toFixed(1).padStart(5)+'%',k));
})().catch(e=>{console.error(e);process.exit(1)});
