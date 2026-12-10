import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { parsePdf, decimal } from '../src/microdata.ts';
const root = new URL('./fixtures/microdata/', import.meta.url);
test('decimais brasileiros',()=>{
  assert.equal(decimal('1.319,50'),1319.5);
  assert.equal(decimal('0,0'),0);
  for (const invalid of ['', '-1','1,1234','1e3','NaN','1.5']) assert.equal(decimal(invalid),null);
});
test('quatro PDFs Microdata', {skip:!process.env.TEST_PRIVATE_PDFS}, async ()=>{
  const expected = JSON.parse(await readFile(new URL('expected-results.json',root),'utf8'));
  const totals = {'11':[3,6,450],'18':[7,13,465.5],'19':[4,8,195],'4':[2,4,209]};
  let all=[];
  for(const [tear,[pages,count,meters]] of Object.entries(totals)){
    const file='TEAR '+tear+' OPS.pdf';
    const task=getDocument({data:new Uint8Array(await readFile(new URL(file,root)))});
    try {
      const pdf=await task.promise;
      assert.equal(pdf.numPages,pages);
      const rows=await parsePdf(pdf,file);
      assert.equal(rows.length,count);
      assert.equal(rows.reduce((sum,row)=>sum+row.normalized.metragem_prevista,0),meters);
      all.push(...rows);
    } finally {await task.destroy();}
  }
  assert.equal(new Set(all.map(row=>row.normalized.codigo_barras)).size,expected.total_pieces);
  assert.equal(all.reduce((sum,row)=>sum+row.normalized.metragem_prevista,0),expected.total_meters);
  assert.equal(all.filter(row=>row.normalized.metragem_prevista===0).length,expected.zero_meters);
  for(const row of all){
    assert.deepEqual(row.issues.filter(issue=>issue.severity==='error'),[]);
    assert.deepEqual(row.normalized, expected.pieces.find(x=>x.codigo_barras===row.normalized.codigo_barras));
  }
});
