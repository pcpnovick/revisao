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
  const yarnCounts = {'4':[4,4],'11':[12,6],'18':[13,49],'19':[8,10]};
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
      const yarns=rows.flatMap(row=>row.yarns);
      assert.deepEqual(['warp','weft'].map(kind=>yarns.filter(yarn=>yarn.kind===kind).length),yarnCounts[tear]);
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

test('fichas sintéticas, rolo preenchido, decimal inválido e código ausente',async()=>{
 const fields=[
  [120,804,'ORDEM DE PRODUÇÃO'],[32,785,'TEAR'],[236,785,'COR'],[429,767,'987654321001002'],
  [27,770,'E00001'],[93,770,'00071'],[171,770,'000'],[232,770,'01000'],[312,771,'8,5'],
  [21,752,'Descrição teste'],[234,752,'Complemento'],[92,724,'0,0'],[175,722,'UR-09'],
  [203,722,'/'],[219,722,'1'],[239,722,'/'],[255,722,'2'],[287,723,'PANAMA 2 x 1'],
  [427,736,'00000000'],[427,723,'CLIENTE TESTE'],[536,520,'10/12/2026'],
  [242,706,'INFORMAÇÕES DE URDUME'],[41,688,'000041'],[80,688,'Tecido'],[305,688,'U-01'],
  [241,664,'INFORMAÇÕES DE TRAMA'],[22,644,'1'],[41,644,'000044'],[85,644,'Fio'],[430,643,'19,83'],[488,643,'TR-01'],
  [22,630,'1'],[41,630,'000044'],[85,630,'Fio'],[430,629,'19,83'],[488,629,'TR-01'],[21,617,'TECELAGEM:'],
 ];
 const getPage=async rows=>({
  getViewport:()=>({transform:[1,0,0,-1,0,842]}),
  getTextContent:async()=>({items:rows.map(([x,y,str])=>({str,transform:[1,0,0,1,x,y]})).reverse()}),
  cleanup:()=>true,
 });
 const read=rows=>parsePdf({numPages:1,getPage:()=>getPage(rows)},'sintético.pdf');
 const [row]=await read(fields);
 assert.equal(row.normalized.rolo_urdume,'UR-09');
 assert.equal(row.normalized.artigo,'00071');
 assert.equal(row.normalized.pedido,'00000000');
 assert.equal(row.normalized.ligamento_tear,'PANAMA 2 x 1');
 assert.deepEqual(row.yarns.filter(y=>y.kind==='weft').map(y=>[y.position,y.sequence,y.quantidade]),[[1,'1',19.83],[2,'1',19.83]]);
 assert.equal(row.issues.filter(i=>i.severity==='error').length,0);
 const [invalid]=await read(fields.filter(([x])=>x!==429).map(([x,y,v])=>[x,y,x===92?'-2,0':v]));
 assert.deepEqual(invalid.issues.filter(i=>i.severity==='error').map(i=>i.field).sort(),['codigo_barras','metragem_prevista']);
 await assert.rejects(()=>read([]),/Nenhuma ficha/);
 await assert.rejects(()=>parsePdf({numPages:101,getPage:()=>getPage([])},'sintético.pdf'),/100 páginas/);
 const task=getDocument({data:new Uint8Array(Buffer.from('%PDF-1.7\ninválido'))});
 try{await assert.rejects(task.promise);}finally{await task.destroy();}
});
