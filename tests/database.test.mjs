import { PGlite } from '@electric-sql/pglite';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { parsePdf } from '../src/microdata.ts';
import { readFile,readdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { test } from 'node:test';

test('migrations, RLS, transições, idempotência e métricas em Postgres WASM',async()=>{
 const db=new PGlite();
 try {
 await db.exec(`
  create role anon; create role authenticated;
  create schema auth; create table auth.users(id uuid primary key);
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
  $$;
  grant usage on schema auth to authenticated,anon;
  create schema storage; create table storage.buckets(id text primary key,name text,public boolean,file_size_limit int,allowed_mime_types text[]);
  create table storage.objects(bucket_id text,name text); alter table storage.objects enable row level security;
  create schema realtime; create table realtime.messages(id int); alter table realtime.messages enable row level security;
  create function realtime.topic() returns text language sql as $$select 'revisao:board'::text$$;
  create function realtime.send(jsonb,text,text,boolean) returns void language sql as $$select$$;
 `);
 const root=new URL('../supabase/migrations/',import.meta.url);
 for(const file of (await readdir(root)).sort())await db.exec(await readFile(new URL(file,root),'utf8'));
 const ids={revisor:'00000000-0000-4000-8000-000000000001',admin:'00000000-0000-4000-8000-000000000002',blocked:'00000000-0000-4000-8000-000000000003'};
 for(const [role,id] of Object.entries(ids)){
  await db.query('insert into auth.users values($1)',[id]);
  await db.query('insert into public.profiles(id,login,full_name,role,must_change_password) values($1,$2,$2,$3,$4)',[id,role,role==='admin'?'admin':'revisor',role==='blocked']);
 }
 const scalar=async(sql,params=[])=>Object.values((await db.query(sql,params)).rows[0])[0];
 const machine=await scalar("insert into public.machines(code,name) values('R1','Revisadeira 1') returning id");
 const batch=crypto.randomUUID(), hash='a'.repeat(64);
 await db.query("insert into storage.objects values('microdata-pdfs',$1)",[batch+'/'+hash+'.pdf']);
 async function login(role){await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[ids[role]??'']);await db.exec('set role '+(role==='anonymous'?'anon':'authenticated'));}
 await login('anonymous');
 await assert.rejects(()=>scalar("select public.find_piece_by_barcode('1')"),/permission denied/);
 await login('blocked');
 await assert.rejects(()=>scalar("select public.find_piece_by_barcode('1')"),/FORBIDDEN/);
 await login('admin');
 const piece={codigo_barras:'123456789001001',tear:'01',artigo:'0001',situacao_microdata:'000',cor:'01',batidas:8.5,descricao_artigo:'Tecido',descricao_completa:'Tecido cru',metragem_prevista:0,item:'1',numero_peca:'1',ligamento_tear:'TELA',pagina_origem:1,posicao_na_pagina:1};
 const file={sha256:hash,name:'sintetico.pdf',page_count:1,pieces:[{normalized:piece,raw:[],yarns:[],issues:[],selected:true}]};
 await scalar('select public.stage_import($1,$2)',[batch,JSON.stringify([file])]);
 const comm=crypto.randomUUID();
 assert.equal((await scalar('select public.commit_import($1,$2)',[batch,comm])).novas,1);
 assert.equal((await scalar('select public.commit_import($1,$2)',[batch,comm])).novas,1);
 const batch2=crypto.randomUUID();
 await db.exec('reset role');
 await db.query("insert into storage.objects values('microdata-pdfs',$1)",[batch2+'/'+hash+'.pdf']);
 await login('admin');
 await scalar('select public.stage_import($1,$2)',[batch2,JSON.stringify([file])]);
 assert.equal((await scalar('select public.commit_import($1,$2)',[batch2,crypto.randomUUID()])).iguais,1);
 await login('revisor');
 assert.equal(await scalar('select count(*)::int from public.import_items'),0);
 await assert.rejects(()=>db.exec("update public.profiles set role='admin'"),/permission denied/);
 const scan=await scalar('select public.find_piece_by_barcode($1)',[piece.codigo_barras]);
 assert.equal(scan.status,'waiting');
 const action=(operation,id,data,request=crypto.randomUUID())=>scalar('select public.inspection_action($1,$2,$3,$4)',[operation,id,JSON.stringify(data),request]);
 const startKey=crypto.randomUUID(), startData={machine_id:machine,machine_confirmed:true};
 const start=await action('start',scan.piece.id,startData,startKey);
 assert.deepEqual(await action('start',scan.piece.id,startData,startKey),start);
 await assert.rejects(()=>action('start',scan.piece.id,startData),/BUSY|CONFLICT/);
 await assert.rejects(()=>action('start',scan.piece.id,{},startKey),/CONFLICT/);
 const id=start.inspection.id;
 const other=await scalar("select id from public.pause_reasons where code='OTHER'");
 await assert.rejects(()=>action('pause',id,{reason_id:other}),/VALIDATION/);
 assert.equal((await action('pause',id,{reason_id:other,details:'Teste'})).inspection.status,'paused');
 await assert.rejects(()=>action('finish',id,{actual_meters:50,quality:false}),/CONFLICT/);
 assert.equal((await action('resume',id,startData)).inspection.status,'running');
 await assert.rejects(()=>action('finish',id,{actual_meters:50,quality:true}),/VALIDATION/);
 assert.equal((await action('finish',id,{actual_meters:100,quality:true,quality_reason:'Teste'})).inspection.status,'completed');
 assert.equal((await scalar("select public.operational_board('completed')")).count,1);
 const today=await scalar("select (now() at time zone 'America/Sao_Paulo')::date::text");
 const summary=await scalar('select public.dashboard_summary($1,$1)',[today]);
 assert.equal(summary.pieces,1);assert.equal(summary.second_meters,100);
 assert.equal(await scalar('select count(*)::int from public.audit_logs'),0);
 await login('admin');
 if(process.env.TEST_PRIVATE_PDFS){
  const fixtures=new URL('./fixtures/microdata/',import.meta.url);
  const parsedFiles=[];
  for(const [index,tear] of [4,11,18,19].entries()){
   const name='TEAR '+tear+' OPS.pdf';
   const task=getDocument({data:new Uint8Array(await readFile(new URL(name,fixtures)))});
   try{
    const pdf=await task.promise;
    const pieces=await parsePdf(pdf,name);
    parsedFiles.push({sha256:String(index+1).repeat(64),name,page_count:pdf.numPages,pieces});
   }finally{await task.destroy();}
  }
  for(let attempt=0;attempt<2;attempt++){
   const batch=crypto.randomUUID();
   await db.exec('reset role');
   for(const file of parsedFiles)await db.query("insert into storage.objects values('microdata-pdfs',$1)",[batch+'/'+file.sha256+'.pdf']);
   await login('admin');
   await scalar('select public.stage_import($1,$2)',[batch,JSON.stringify(parsedFiles)]);
   const result=await scalar('select public.commit_import($1,$2)',[batch,crypto.randomUUID()]);
   assert.deepEqual(result,{novas:attempt?0:31,iguais:attempt?31:0,omitidas:0,conflitos:0,metros_novos:attempt?0:1319.5});
   assert.equal(await scalar('select count(*)::int from public.fabric_pieces'),32);
   assert.equal(await scalar('select count(*)::int from public.inspections'),1);
  }
 }
 }finally{await db.close();}
});
