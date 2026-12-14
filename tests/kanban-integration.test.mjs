import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile,readdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {PGlite} from '@electric-sql/pglite';
import {pg_trgm} from '@electric-sql/pglite/contrib/pg_trgm';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import {parsePdf} from '../supabase/functions/_shared/microdata.ts';
import {mapOriginal,validItem} from '../supabase/functions/_shared/review-mapping.ts';
import {bytes,digest,sign,verify} from '../supabase/functions/_shared/review-wire.ts';

const sourceRoot=process.env.TEST_KANBAN_REPO;
const pdfDirectory=process.env.TEST_INTEGRATION_PDFS;
const actor='00000000-0000-4000-8000-000000000001';
const scalar=async(db,sql,params=[])=>Object.values((await db.query(sql,params)).rows[0])[0];
const migrations=async(db,root)=>{
 for(const name of (await readdir(root)).sort())await db.exec(await readFile(resolve(root,name),'utf8'));
};

test('31 peças dos quatro PDFs atravessam os dois bancos locais e a reentrega preserva os efeitos',
 {skip:!sourceRoot||!pdfDirectory},async()=>{
 const {extractRegions,parseMetres}=await import(pathToFileURL(resolve(sourceRoot,'src/regions.ts')).href);
 const kanban=new PGlite({extensions:{pg_trgm}}),review=new PGlite();
 try{
  const stubs=await readFile(new URL('./support/supabase-stubs.sql',import.meta.url),'utf8');
  await review.exec(stubs);
  await kanban.exec(stubs);
  await kanban.exec(`create schema extensions; create extension pg_trgm with schema extensions; create publication supabase_realtime;
   create or replace function storage.foldername(text) returns text[] language sql as $$select string_to_array($1,'/')$$;`);
  await migrations(kanban,resolve(sourceRoot,'supabase/migrations'));
  await migrations(review,resolve('supabase/migrations'));
  await kanban.exec(`insert into auth.users(id) values('${actor}'); insert into public.profiles(id,full_name,role) values('${actor}','Teste','PCP');
    update ecosimple_private.review_integration_settings set enqueue_enabled=true,dispatch_enabled=true,dry_run=false;
    set request.jwt.claim.sub='${actor}';`);
  let pages=0;
  for(const tear of [4,11,18,19]){
   const name='TEAR '+tear+' OPS.pdf';
   const contents=await readFile(resolve(pdfDirectory,name));
   const sha=await digest(contents);
   const task=getDocument({data:new Uint8Array(contents)});
   const doc=await task.promise;
   try{
    pages+=doc.numPages;
    const rows=[];
    for(let page=1;page<=doc.numPages;page++){
     for(const row of extractRegions((await (await doc.getPage(page)).getTextContent()).items,page)){
      rows.push({...row,metros:parseMetres(row.metros),delivery_date:'2099-01-01'});
     }
    }
    const path=actor+'/'+crypto.randomUUID()+'.pdf';
    await kanban.query("insert into storage.objects(bucket_id,name) values('ecosimple-orders',$1)",[path]);
    const args=[name,sha,path,JSON.stringify(rows),rows.length];
    const query='select public.eco_confirm_import($1,$2,$3,$4,$5)';
    const imported=await scalar(kanban,query,args);
    assert.equal(imported.length,rows.length);
    assert.ok(imported.every(row=>row.status==='criada'));
    assert.deepEqual(await scalar(kanban,query,args),imported);
    const job=await scalar(kanban,'select public.eco_review_claim()');
    const manifest=JSON.parse(job.manifest_wire);
    assert.equal(await digest(bytes(job.manifest_wire)),job.manifest_hash);
    assert.ok(manifest.items.every(validItem));
    const sig={keyId:'fixture',eventId:job.id,timestamp:new Date().toISOString(),nonce:crypto.randomUUID(),manifestHash:job.manifest_hash,pdfHash:sha};
    assert.equal(await verify(sig,'4d'.repeat(32),await sign(sig,'4d'.repeat(32))),true);
    const begin='select public.receive_kanban_begin($1,$2,$3,$4)';
    const commit='select public.receive_kanban_commit($1,$2,$3,$4)';
    assert.deepEqual(await scalar(review,begin,[manifest,job.manifest_hash,sig.nonce,sig.timestamp]),{receipt:null});
    const extraction={page_count:doc.numPages,pieces:await parsePdf(doc,'')};
    const mapped=mapOriginal(extraction,manifest.items,name);
    assert.equal(mapped.accepted.length,rows.length);
    assert.equal(mapOriginal(extraction,manifest.items.slice(0,1),name).accepted.length,1);
    const [first]=manifest.items;
    const changed={...first,confirmed_fields:{...first.confirmed_fields,cliente:'Teste corrigido'}};
    assert.equal(mapOriginal(extraction,[changed],name).scope[0].outcome,'pending');
    assert.equal(mapOriginal(extraction,[{...changed,corrections:{cliente:{before:first.confirmed_fields.cliente,
     after:'Teste corrigido',reason:'Conferência sintética'}}}],name).accepted.length,1);
    await review.query("insert into storage.objects(bucket_id,name) values('microdata-pdfs',$1)",[job.id+'/'+sha+'.pdf']);
    const file={name,sha256:sha,page_count:doc.numPages,pieces:mapped.accepted};
    const receipt=await scalar(review,commit,[manifest,job.manifest_hash,file,JSON.stringify(mapped.scope)]);
    assert.equal(receipt.counts.novas,rows.length);
    assert.deepEqual(await scalar(review,begin,[manifest,job.manifest_hash,crypto.randomUUID(),sig.timestamp]),{receipt});
    assert.equal(await scalar(kanban,'select public.eco_review_finish($1,$2,$3,$4,$5)',[job.id,job.lease_token,'synced',null,receipt]),true);
    const reimportPath=actor+'/'+crypto.randomUUID()+'.pdf';
    await kanban.query("insert into storage.objects(bucket_id,name) values('ecosimple-orders',$1)",[reimportPath]);
    const reimported=await scalar(kanban,query,[name,sha,reimportPath,JSON.stringify(rows),rows.length]);
    assert.ok(reimported.every(row=>row.status==='duplicada'));
    const replay=await scalar(kanban,'select public.eco_review_claim()');
    const replayManifest=JSON.parse(replay.manifest_wire);
    assert.deepEqual(await scalar(review,begin,[replayManifest,replay.manifest_hash,crypto.randomUUID(),sig.timestamp]),{receipt:null});
    await review.query("insert into storage.objects(bucket_id,name) values('microdata-pdfs',$1)",[replay.id+'/'+sha+'.pdf']);
    const identical=await scalar(review,commit,[replayManifest,replay.manifest_hash,file,JSON.stringify(mapped.scope)]);
    assert.equal(identical.counts.iguais,rows.length);
    assert.equal(identical.counts.novas,0);
    assert.equal(await scalar(kanban,'select public.eco_review_finish($1,$2,$3,$4,$5)',[replay.id,replay.lease_token,'synced',null,identical]),true);
   }finally{await task.destroy();}
  }
  assert.equal(pages,16);
  assert.equal(await scalar(kanban,'select count(*)::int from public.order_stage_cycles'),31);
  assert.deepEqual((await review.query(`select count(*)::int pieces,sum(metragem_prevista)::float meters,
    count(*) filter(where metragem_prevista=0)::int zeros from public.fabric_pieces`)).rows,[{pieces:31,meters:1319.5,zeros:2}]);
  assert.deepEqual((await review.query("select kind,count(*)::int total from public.piece_yarns group by kind order by kind")).rows,
   [{kind:'warp',total:37},{kind:'weft',total:69}]);
 }finally{await kanban.close();await review.close();}
});
