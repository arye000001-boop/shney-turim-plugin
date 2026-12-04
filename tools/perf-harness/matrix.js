'use strict';
const path=require('path');const {runOne}=require('./run');
const [,, A,B,mode]=process.argv;
const VARIANTS={
  default:{},
  nik:{hideNikud:true,hideTeamim:true,hidePunctuation:true},
  big_font:{fontSize:19,lineHeight:1.8,margin:14},
  fn2:{footnoteTwoColumn:true,footnoteFontSize:11},
  nohead:{showHeader:false,columnGap:20,paragraphSpacing:0.9},
  a5:{pageWidthMm:148,pageHeightMm:210}
};
const CASES=mode==='quick'?[
  ['small','default',1],['small','default',2],['nikud','nik',2],['notes','fn2',2],['notes','default',1],['longnotes','default',2],['longnotes','big_font',1],['onelong','default',2],['onelong','a5',1],['notes','nohead',2],['nikud','big_font',2]
]:[
  ['small','default',1],['small','default',2],['small','a5',2],['small','big_font',1],['nikud','nik',2],['nikud','nik',1],['nikud','big_font',2],
  ['notes','fn2',2],['notes','default',1],['notes','nohead',2],['notes','a5',1],['longnotes','default',2],['longnotes','big_font',1],['longnotes','fn2',2],['longnotes','a5',2],
  ['onelong','default',2],['onelong','a5',1],['onelong','big_font',2],['medium','default',2],['medium','nik',1],['notesmid','default',2],['notesmid','fn2',1]
];
const [,,,,,from,to]=process.argv;
(async()=>{
  let bad=0;
  for(const [book,vn,cols] of CASES.slice(+from||0,to?+to:undefined)){
    const a=await runOne(path.resolve(A),book,VARIANTS[vn],cols,{}); const b=await runOne(path.resolve(B),book,VARIANTS[vn],cols,{});
    const same=a.totalHash===b.totalHash&&a.pageCount===b.pageCount;
    if(!same)bad++;
    console.log((same?'SAME':'DIFF'),book.padEnd(10),vn.padEnd(9),'cols',cols,'pages',a.pageCount+'/'+b.pageCount,'hash',a.totalHash+'/'+b.totalHash,'ms',Math.round(a.total)+'->'+Math.round(b.total));
  }
  console.log(bad===0?'ALL IDENTICAL':('DIFFERENCES: '+bad));
  process.exit(bad?1:0);
})().catch(e=>{console.error(e.stack||e.message);process.exit(2)});
