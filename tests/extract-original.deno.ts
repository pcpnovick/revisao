import { extractOriginal } from '../supabase/functions/_shared/extract-original.ts';
import { makePdf } from './support/synthetic-microdata.mjs';

Deno.test('extração de servidor lê fichas sintéticas válidas',async()=>{
 const result=await extractOriginal(new Uint8Array(makePdf(3)));
 if(result.page_count!==3||result.pieces.length!==3||result.pieces.some(piece=>piece.normalized.metragem_prevista!==54.5))
  throw new Error('Extração sintética divergente.');
});

Deno.test('extração de servidor recusa assinatura e documento inválidos',async()=>{
 for(const input of ['invalido','%PDF-1.7\ninvalido']){
  let rejected=false;
  try{await extractOriginal(new TextEncoder().encode(input));}catch{rejected=true;}
  if(!rejected)throw new Error('PDF inválido aceito.');
 }
});

Deno.test({name:'extração independente compara as quatro amostras privadas',ignore:Deno.env.get('TEST_PRIVATE_PDFS')!=='1',fn:async()=>{
 const root=new URL('./fixtures/microdata/',import.meta.url);
 const expected=JSON.parse(await Deno.readTextFile(new URL('expected-results.json',root)));
 const records=[];
 for(const tear of [4,11,18,19]){
  const name='TEAR '+tear+' OPS.pdf';
  const result=await extractOriginal(await Deno.readFile(new URL(name,root)));
  records.push(...result.pieces.map(p=>({...p.normalized,arquivo_origem:name})));
 }
 if(records.length!==31||records.reduce((sum,row)=>sum+(row.metragem_prevista??0),0)!==1319.5)throw new Error('Total do original divergente.');
 for(const row of records){
  const golden=expected.pieces.find((item:{codigo_barras:string})=>item.codigo_barras===row.codigo_barras);
  if(!golden||Object.entries(golden).some(([key,value])=>Reflect.get(row,key)!==value))throw new Error('Campo do PDF divergente.');
 }
}});
