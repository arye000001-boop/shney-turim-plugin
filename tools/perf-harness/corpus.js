'use strict';
// ספרים סינתטיים דטרמיניסטיים בפורמט שאוצריא מחזירה (HTML שטוח, שורות מופרדות ב-\n)
function rng(seed){let a=seed>>>0;return function(){a|=0;a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296;};}
const CONS='בגדהוזחטיכלמנסעפצקרשת', VOW='אויה';
const NIKUD=['\u05B0','\u05B1','\u05B2','\u05B3','\u05B4','\u05B5','\u05B6','\u05B7','\u05B8','\u05B9','\u05BB','\u05BC'];
const TEAMIM=['\u0591','\u0592','\u0593','\u0594','\u0596','\u059A','\u05A3','\u05A5'];
function mkWord(r,o){const len=2+Math.floor(r()*6);let w='';for(let i=0;i<len;i++){const ch=r()<0.8?CONS[Math.floor(r()*CONS.length)]:VOW[Math.floor(r()*VOW.length)];w+=ch;if(o.nikud&&r()<0.8)w+=NIKUD[Math.floor(r()*NIKUD.length)];if(o.teamim&&r()<0.25)w+=TEAMIM[Math.floor(r()*TEAMIM.length)];}return w;}
function mkSentence(r,o,words){const out=[];for(let i=0;i<words;i++){let w=mkWord(r,o);const k=r();if(o.inline&&k<0.04)w='<b>'+w+'</b>';else if(o.inline&&k<0.07)w='<i>'+w+'</i>';else if(o.inline&&k<0.09)w='<small>'+w+'</small>';else if(o.inline&&k<0.10)w='<big>'+w+'</big>';else if(o.inline&&k<0.11)w='<span>'+w+' '+mkWord(r,o)+'</span>';out.push(w);}return out.join(' ');}
function mkBook(spec){
  const r=rng(spec.seed||1);const lines=[];let fn=0;
  lines.push('<h1>'+mkSentence(r,spec,3)+'</h1>');
  for(let p=0;p<spec.paragraphs;p++){
    if(spec.headEvery&&p%spec.headEvery===0)lines.push('<h2>'+mkSentence(r,spec,2+Math.floor(r()*3))+'</h2>');
    const words=spec.minWords+Math.floor(r()*(spec.maxWords-spec.minWords+1));
    let text=mkSentence(r,spec,words);
    if(spec.footnotes){const nf=r()<spec.footnotes?1+Math.floor(r()*3):0;const parts=text.split(' ');for(let k=0;k<nf;k++){fn++;const pos=1+Math.floor(r()*(parts.length-1));const fwords=spec.fnWords?(spec.fnWords[0]+Math.floor(r()*(spec.fnWords[1]-spec.fnWords[0]+1))):12;parts[pos]=parts[pos]+'<sup class="footnote-marker">'+fn+'</sup><i class="footnote">'+mkSentence(r,spec,fwords)+'</i>';}text=parts.join(' ');}
    if(spec.br&&r()<0.2)text+='<br>'+mkSentence(r,spec,6);
    lines.push(text);
  }
  return lines.join('\n');
}
const CORPUS={
  small:    {seed:11,paragraphs:40, minWords:20,maxWords:90, headEvery:8, inline:true},
  nikud:    {seed:12,paragraphs:60, minWords:20,maxWords:120,headEvery:10,inline:true,nikud:true,teamim:true},
  notes:    {seed:13,paragraphs:80, minWords:30,maxWords:140,headEvery:12,inline:true,footnotes:0.5,fnWords:[5,40]},
  longnotes:{seed:14,paragraphs:30, minWords:60,maxWords:200,headEvery:10,inline:true,footnotes:0.9,fnWords:[80,500]},
  onelong:  {seed:15,paragraphs:1,  minWords:6000,maxWords:6000,inline:true},
  medium:   {seed:16,paragraphs:700,minWords:15,maxWords:150,headEvery:15,inline:true,footnotes:0.15,fnWords:[5,30],br:true},
  notesmid: {seed:19,paragraphs:600,minWords:20,maxWords:150,headEvery:20,inline:true,nikud:true,footnotes:0.6,fnWords:[5,50]},
  mid2:     {seed:21,paragraphs:1800,minWords:15,maxWords:180,headEvery:25,inline:true,footnotes:0.1,fnWords:[5,30]},
  big:      {seed:17,paragraphs:4000,minWords:15,maxWords:180,headEvery:25,inline:true,footnotes:0.1,fnWords:[5,30]},
  bignotes: {seed:18,paragraphs:3000,minWords:20,maxWords:160,headEvery:25,inline:true,nikud:true,footnotes:0.5,fnWords:[5,60]}
};
module.exports={CORPUS,mkBook};
if(require.main===module){for(const k of Object.keys(CORPUS)){const b=mkBook(CORPUS[k]);console.log(k,(b.length/1024).toFixed(0)+'KB',b.split('\n').length+' lines');}}
