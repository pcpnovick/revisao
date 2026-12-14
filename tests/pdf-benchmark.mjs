import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { parsePdf } from '../src/microdata.ts';

import { makePdf } from './support/synthetic-microdata.mjs';

for(const pages of [1,10,100]){
 const pdf=makePdf(pages);
 const samples=[];let peakRss=0, peakHeap=0;
 for(let run=0;run<10;run++){
  global.gc?.();
  const baseline=process.memoryUsage();
  const start=performance.now();
  const task=getDocument({data:new Uint8Array(pdf)});
  try {
   const rows=await parsePdf(await task.promise,'benchmark-sintetico.pdf',()=>{
    const memory=process.memoryUsage();
    peakRss=Math.max(peakRss,memory.rss-baseline.rss);
    peakHeap=Math.max(peakHeap,memory.heapUsed-baseline.heapUsed);
   });
   assert.equal(rows.length,pages);
   assert.equal(rows.filter(row=>row.issues.some(issue=>issue.severity==='error')).length,0);
  }finally{await task.destroy();}
  samples.push(performance.now()-start);
 }
 const steady=samples.slice(1).sort((a,b)=>a-b);
 const pct=p=>Math.round(steady[Math.ceil(p*steady.length)-1]*100)/100;
 console.log(JSON.stringify({pages,bytes:pdf.length,first_ms:Math.round(samples[0]),warm_samples:steady.length,p50:pct(.5),p95:pct(.95),p99:pct(.99),max_delta_rss_mib:Math.round(peakRss/2**20*100)/100,max_delta_heap_mib:Math.round(peakHeap/2**20*100)/100}));
}
