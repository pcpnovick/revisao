import { PGlite } from '@electric-sql/pglite';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { parsePdf } from '../src/microdata.ts';
import { readFile,readdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { test } from 'node:test';

test('migrations, RLS, transições, idempotência e métricas em Postgres WASM',async()=>{
 const db=new PGlite();
 try {
 await db.exec(await readFile(new URL('./support/supabase-stubs.sql',import.meta.url),'utf8'));
 const root=new URL('../supabase/migrations/',import.meta.url);
 for(const file of (await readdir(root)).sort())await db.exec(await readFile(new URL(file,root),'utf8'));
 const ids={revisor:'00000000-0000-4000-8000-000000000001',admin:'00000000-0000-4000-8000-000000000002',blocked:'00000000-0000-4000-8000-000000000003'};
 for(const [role,id] of Object.entries(ids)){
  await db.query('insert into auth.users values($1)',[id]);
  await db.query('insert into auth.sessions values($1,$1)',[id]);
  await db.query('insert into public.profiles(id,login,full_name,role,must_change_password) values($1,$2,$2,$3,$4)',[id,role,role==='admin'?'admin':'revisor',role==='blocked']);
 }
 const scalar=async(sql,params=[])=>Object.values((await db.query(sql,params)).rows[0])[0];
 const machine=await scalar("insert into public.machines(code,name) values('R1','Revisadeira 1') returning id");
 const otherMachine=await scalar("insert into public.machines(code,name,active) values('R2','Revisadeira 2',false) returning id");
 const batch=crypto.randomUUID(), hash='a'.repeat(64);
 await db.query("insert into storage.objects(bucket_id,name) values('microdata-pdfs',$1)",[batch+'/'+hash+'.pdf']);
 async function login(role){await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[ids[role]??'']);await db.exec('set role '+(role==='anonymous'?'anon':'authenticated'));}
 await login('anonymous');
 await assert.rejects(()=>scalar("select public.find_piece_by_barcode('1')"),/permission denied/);
 await login('blocked');
 await assert.rejects(()=>scalar("select public.find_piece_by_barcode('1')"),/FORBIDDEN/);
 await login('admin');
 const piece={codigo_barras:'123456789001001',tear:'01',artigo:'0001',situacao_microdata:'000',cor:'01',batidas:8.5,descricao_artigo:'Tecido',descricao_cor:'cru',descricao_completa:'Tecido cru',metragem_prevista:0,rolo_urdume:null,item:'1',numero_peca:'1',ligamento_tear:'TELA',pedido:null,cliente:null,pagina_origem:1,posicao_na_pagina:1};
 const file={sha256:hash,name:'sintetico.pdf',page_count:1,pieces:[{normalized:piece,raw:[],yarns:[],issues:[],selected:true}]};
 const attest=(batch,file)=>db.query('select public.attest_import_file($1,$2,$3,$4)',[ids.admin,batch,file.sha256,JSON.stringify({page_count:file.page_count,pieces:file.pieces})]);
 piece.arquivo_origem=file.name;
 await db.exec('reset role');
 await attest(batch,file);
 await login('admin');
 const forged={...file,pieces:[{...file.pieces[0],normalized:{...piece,metragem_prevista:99}}]};
 await assert.rejects(()=>scalar('select public.stage_import($1,$2)',[batch,JSON.stringify([forged])]),/sem justificativa/);
 await assert.rejects(()=>scalar('select public.stage_import($1,$2)',[batch,JSON.stringify([{...file,pieces:[]}])]),/fichas divergem/);
 await scalar('select public.stage_import($1,$2)',[batch,JSON.stringify([file])]);
 const comm=crypto.randomUUID();
 assert.equal((await scalar('select public.commit_import($1,$2)',[batch,comm])).novas,1);
 assert.equal((await scalar('select public.commit_import($1,$2)',[batch,comm])).novas,1);
 const batch2=crypto.randomUUID();
 await db.exec('reset role');
 await db.query("insert into storage.objects(bucket_id,name) values('microdata-pdfs',$1)",[batch2+'/'+hash+'.pdf']);
 await attest(batch2,file);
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
 assert.equal((await scalar('select public.terminal_resources()'))[0].busy,true);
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
 const board=await scalar('select public.board_page($1,$2,$3,$4)',['completed',piece.codigo_barras,30,'{"tear":["01"],"quality":"true"}']);
 assert.equal(board.count,1);assert.equal(board.rows[0].codigo_barras,piece.codigo_barras);assert.equal(board.meters,100);
 assert.equal((await scalar('select public.board_page($1,$2,$3,$4)',['waiting','',30,'{}'])).count,0);
 const today=await scalar("select (now() at time zone 'America/Sao_Paulo')::date::text");
 const summary=await scalar('select public.dashboard_summary($1,$1)',[today]);
 assert.equal(summary.pieces,1);assert.equal(summary.second_meters,100);
 const breakdown=await scalar('select public.dashboard_breakdown($1,$1,$2)',[today,'qualidade']);
 assert.equal(breakdown.rows[0].label,'teste');
 assert.equal(breakdown.rows[0].second_meters,100);
 const history=await scalar('select public.get_history($1,$1,$2,$3)',[today,piece.codigo_barras,'{"status":"completed","tear":["01"]}']);
 assert.equal(history.length,1);
 assert.equal(history[0].piece_snapshot.codigo_barras,piece.codigo_barras);
 assert.equal(await scalar('select count(*)::int from public.audit_logs'),0);
 await assert.rejects(()=>scalar('select public.machine_production_report($1,$1)',[today]),/FORBIDDEN/);
 await login('admin');
 const generalReport=await scalar('select public.machine_production_report($1,$1)',[today]);
 const machineReport=await scalar('select public.machine_production_report($1,$1,$2)',[today,machine]);
 assert.equal(generalReport.totals.meters,100);
 assert.equal(generalReport.totals.second_pieces,1);
 assert.equal(generalReport.daily.length,1);
 assert.equal(generalReport.machines[0].id,machine);
 assert.deepEqual(machineReport,generalReport);
 const otherReport=await scalar('select public.machine_production_report($1,$1,$2)',[today,otherMachine]);
 assert.equal(otherReport.totals.pieces,0);
 assert.deepEqual(otherReport.machines,[]);
 await assert.rejects(()=>scalar('select public.machine_production_report($1,$1,$2)',[today,crypto.randomUUID()]),/revisadeira inválida/);
 const emptyReport=await scalar('select public.machine_production_report($1,$1)',['2020-01-01']);
 assert.equal(emptyReport.totals.pieces,0);
 assert.deepEqual(emptyReport.machines,[]);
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
   for(const file of parsedFiles){
    await db.query("insert into storage.objects(bucket_id,name) values('microdata-pdfs',$1)",[batch+'/'+file.sha256+'.pdf']);
    await attest(batch,file);
   }
   await login('admin');
   await scalar('select public.stage_import($1,$2)',[batch,JSON.stringify(parsedFiles)]);
   const result=await scalar('select public.commit_import($1,$2)',[batch,crypto.randomUUID()]);
   assert.deepEqual(result,{novas:attempt?0:31,iguais:attempt?31:0,omitidas:0,conflitos:0,metros_novos:attempt?0:1319.5});
   assert.equal(await scalar('select count(*)::int from public.fabric_pieces'),32);
   assert.equal(await scalar('select count(*)::int from public.inspections'),1);
  }
 }
 await login('revisor');
 await assert.rejects(()=>scalar('select public.manage_profile($1,$2,$3,$4,$5)',[ids.revisor,ids.revisor,'reset','{}','Teste']),/permission denied/);
 await db.exec('reset role');
 const manage=(target,operation,patch)=>scalar('select public.manage_profile($1,$2,$3,$4,$5)',[ids.admin,target,operation,JSON.stringify(patch),'Teste']);
 await assert.rejects(()=>manage(ids.admin,'edit',{active:false,full_name:'Admin',role:'admin'}),/último administrador/);
 await manage(ids.revisor,'reset',{});
 await login('revisor');
 assert.equal(await scalar('select public.current_session_is_active()'),false);
 await assert.rejects(()=>scalar('select public.find_piece_by_barcode($1)',[piece.codigo_barras]),/FORBIDDEN/);
 await db.exec('reset role');
 await manage(ids.revisor,'reset_done',{});
 await db.query('insert into auth.sessions values($1,$1)',[ids.revisor]);
 await scalar('select public.manage_profile($1,$1,$2,$3,$4)',[ids.revisor,'complete',JSON.stringify({session_id:ids.revisor}),null]);
 await login('revisor');
 assert.equal((await scalar('select public.find_piece_by_barcode($1)',[piece.codigo_barras])).found,true);
 await assert.rejects(()=>scalar('select public.traceability_report($1)',[piece.codigo_barras]),/FORBIDDEN/);
 await login('admin');
 assert.equal(await scalar('select public.update_setting($1,$2,$3)',['variance_percent',12,'Ajuste sintético']),12);
 const original=await scalar('select updated_at::text from public.fabric_pieces where id=$1',[scan.piece.id]);
 const patch=JSON.stringify({cliente:'Cliente sintético',numero_op:'OP-TESTE-001'});
 await scalar('select public.correct_piece($1,$2,$3,$4,$5)',[scan.piece.id,patch,original,'Teste de versão',crypto.randomUUID()]);
 await assert.rejects(()=>scalar('select public.correct_piece($1,$2,$3,$4,$5)',[scan.piece.id,patch,original,'Versão antiga',crypto.randomUUID()]),/cadastro alterado/);
 assert.equal((await scalar('select public.get_history($1,$1,$2,$3)',[today,piece.codigo_barras,'{}']))[0].piece_snapshot.cliente,null);
 await db.exec('reset role');
 const batchTiming=await db.query(`
  insert into public.fabric_pieces(codigo_barras,tear,artigo,situacao_microdata,cor,batidas,descricao_artigo,descricao_completa,metragem_prevista,item,numero_peca,ligamento_tear,source_item_id)
  select (930000000000000+g)::text,'01','0001','000','01',8.5,'Sintético','Sintético',100,'1','1','TELA',source_item_id
  from generate_series(1,11) g cross join (select source_item_id from public.fabric_pieces limit 1) as source returning id
 `);
 const otherReason=await scalar("select id from public.pause_reasons where code='SHIFT_END'");
 await db.transaction(async tx=>{
  for(const [i,row] of batchTiming.rows.entries()){
   const single=i===10;
   const day=single?'2026-04-07':'2026-04-06';
   const started=day+'T08:00:00-03:00', finished=day+'T08:45:00-03:00';
   const second=i<2;
   const actual=second?75:i===9?150:100;
   const {rows:[entry]}=await tx.query(`insert into public.inspections(piece_id,started_by,current_reviewer_id,current_machine_id,finished_by,status,started_at,finished_at,expected_meters,actual_meters,is_second_quality,second_quality_reason,is_current_result,piece_snapshot)
    values($1,$2,$2,$3,$2,'completed',$4,$5,100,$6,$7,$8,false,'{}') returning id`,[row.id,ids.admin,machine,started,finished,actual,second,second?'Sintético':null]);
   const segment=(start,end)=>tx.query('insert into public.inspection_segments(inspection_id,reviewer_id,machine_id,started_at,ended_at) values($1,$2,$3,$4,$5)',[entry.id,ids.admin,machine,start,end]);
   if(single){
    await segment(started,day+'T08:15:00-03:00');
    await tx.query(`insert into public.inspection_pauses(inspection_id,reason_id,reason_snapshot,started_by,ended_by,machine_id,started_at,ended_at)
     values($1,$2,'Fim de turno',$3,$3,$4,$5,$6)`,[entry.id,otherReason,ids.admin,machine,day+'T08:15:00-03:00',day+'T08:25:00-03:00']);
    await segment(day+'T08:25:00-03:00',finished);
   }else{await segment(started,finished);}
   await tx.query('update public.inspections set is_current_result=true where id=$1',[entry.id]);
  }
 });
 await login('admin');
 const cohort=await scalar('select public.dashboard_summary($1,$1)',['2026-04-06']);
 assert.equal(cohort.pieces,10);assert.equal(cohort.meters,1000);
 assert.equal(cohort.second_pieces/cohort.pieces,.2);assert.equal(cohort.second_meters/cohort.meters,.15);
 const duration=await scalar('select public.dashboard_summary($1,$1)',['2026-04-07']);
 assert.equal(duration.pauses[0].seconds,600);assert.ok(Math.abs(duration.net_hours*60-35)<.0001);
 assert.ok(Math.abs(duration.productivity-171.4286)<.0001);
 const [timed]=await scalar('select public.get_history($1,$1,$2,$3)',['2026-04-07','','{}']);
 const timeline=await scalar('select public.inspection_timeline($1)',[timed.id]);
 const malformed=timeline.map((t,i)=>i===1?{...t,started_at:'2026-04-07T08:16:00-03:00'}:t);
 const repair=intervals=>scalar('select public.correct_inspection_timing($1,$2,$3,$4,$5)',[timed.id,timed.updated_at,'Ajuste sintético',JSON.stringify(intervals),crypto.randomUUID()]);
 await assert.rejects(()=>repair(malformed),/intervalos contínuos/);
 const corrected=timeline.map((t,i)=>i===0?{...t,started_at:'2026-04-07T08:05:00-03:00'}:t);
 await repair(corrected);
 const after=await scalar('select public.dashboard_summary($1,$1)',['2026-04-07']);
 assert.equal(after.pieces,1);assert.equal(after.meters,100);assert.equal(after.productivity,200);
 const currentTiming=await scalar('select updated_at::text from public.inspections where id=$1',[timed.id]);
 const midnight=[['2026-04-07T23:48:00-03:00','2026-04-07T23:58:00-03:00'],['2026-04-07T23:58:00-03:00','2026-04-08T00:08:00-03:00'],['2026-04-08T00:08:00-03:00','2026-04-08T00:28:00-03:00']];
 const crossed=timeline.map((t,i)=>({...t,started_at:midnight[i][0],ended_at:midnight[i][1]}));
 await scalar('select public.correct_inspection_timing($1,$2,$3,$4,$5)',[timed.id,currentTiming,'Virada de data sintética',JSON.stringify(crossed),crypto.randomUUID()]);
 const previousDay=await scalar('select public.dashboard_summary($1,$1)',['2026-04-07']);
 const nextDay=await scalar('select public.dashboard_summary($1,$1)',['2026-04-08']);
 assert.equal(previousDay.pieces,0);assert.equal(previousDay.pauses[0].seconds,120);
 assert.equal(nextDay.pieces,1);assert.equal(nextDay.pauses[0].seconds,480);assert.equal(nextDay.productivity,200);
 const pendingBatch=crypto.randomUUID();
 await db.exec('reset role');
 await db.query("insert into storage.objects(bucket_id,name) values('microdata-pdfs',$1)",[pendingBatch+'/'+hash+'.pdf']);
 await login('admin');
 const newFile={...file,pieces:[{...file.pieces[0],normalized:{...piece,cliente:'Correção da nova origem'}}]};
 await assert.rejects(()=>scalar('select public.stage_import($1,$2)',[pendingBatch,JSON.stringify([newFile])]),/validação do original pendente/);
 await db.exec('reset role');
 await attest(pendingBatch,newFile);
 await login('admin');
 await scalar('select public.stage_import($1,$2)',[pendingBatch,JSON.stringify([newFile])]);
 assert.ok((await scalar('select public.ready_imports()')).some(row=>row.id===pendingBatch));
 assert.equal((await scalar('select public.commit_import($1,$2)',[pendingBatch,crypto.randomUUID()])).conflitos,1);
 const [conflict]=await scalar('select public.import_conflicts($1)',[pendingBatch]);
 assert.equal(conflict.current_piece.cliente,'Cliente sintético');
 const resolved=await scalar('select public.resolve_import_conflict($1,$2,$3,$4)',[conflict.id,conflict.expected_version,'Conferência sintética',crypto.randomUUID()]);
 assert.equal(resolved.cliente,'Correção da nova origem');
 const trace=await scalar('select public.traceability_report($1)',[piece.codigo_barras]);
 assert.equal(trace.source.page,1);assert.equal(trace.piece.cliente,resolved.cliente);assert.equal(trace.reviews[0].status,'completed');
 assert.deepEqual(await scalar('select public.import_conflicts($1)',[pendingBatch]),[]);
 assert.equal((await scalar('select public.get_history($1,$1,$2,$3)',[today,piece.codigo_barras,'{}']))[0].piece_snapshot.cliente,null);
 await action('authorize',scan.piece.id,{reason:'Validação sintética de reinspeção'});
 await login('revisor');
 const reinspection=await action('start',scan.piece.id,startData);
 assert.equal((await scalar('select public.dashboard_summary($1,$1)',[today])).meters,100);
 await action('finish',reinspection.inspection.id,{actual_meters:70,quality:false});
 const replacement=await scalar('select public.dashboard_summary($1,$1)',[today]);
 assert.equal(replacement.pieces,1);assert.equal(replacement.meters,70);assert.equal(replacement.second_meters,0);
 assert.deepEqual((await db.query('select value from public.filter_choices($1,$2,$3)',['history','revisadeira','adeira'])).rows,[{value:'Revisadeira 1'}]);
 assert.equal((await scalar('select public.get_history($1,$1,$2,$3)',[today,piece.codigo_barras,'{"revisadeira":["Outra"]}'])).length,0);
 await assert.rejects(()=>db.query('select * from public.list_orphan_pdfs()'),/FORBIDDEN/);
 const orphan=crypto.randomUUID()+'/'+hash+'.pdf';
 const fresh=crypto.randomUUID()+'/'+hash+'.pdf';
 await db.exec('reset role');
 await db.query("update storage.objects set created_at=now()-interval '8 days'");
 await db.query("insert into storage.objects(bucket_id,name,created_at) values('microdata-pdfs',$1,now()-interval '8 days'),('microdata-pdfs',$2,now()),('other-bucket',$1,now()-interval '8 days')",[orphan,fresh]);
 await login('admin');
 assert.deepEqual((await db.query('select path from public.list_orphan_pdfs()')).rows,[{path:orphan}]);
 assert.equal(await scalar('select public.claim_orphan_pdf($1)',[batch+'/'+hash+'.pdf']),false);
 assert.equal(await scalar('select public.claim_orphan_pdf($1)',[fresh]),false);
 assert.equal(await scalar('select public.claim_orphan_pdf($1)',[orphan]),true);
 assert.equal(await scalar('select public.claim_orphan_pdf($1)',[orphan]),true);
 assert.equal(await scalar('select private.can_upload_pdf($1)',[orphan]),false);
 await assert.rejects(()=>scalar('select public.finish_orphan_pdf($1)',[orphan]),/permission denied/);
 await db.exec('reset role');
 assert.equal(await scalar('select public.finish_orphan_pdf($1)',[orphan]),false);
 await db.query("delete from storage.objects where bucket_id='microdata-pdfs' and name=$1",[orphan]);
 assert.equal(await scalar('select public.finish_orphan_pdf($1)',[orphan]),true);
 assert.equal(await scalar('select public.finish_orphan_pdf($1)',[orphan]),true);
 assert.equal(await scalar("select count(*)::int from public.audit_logs where action='remove_orphan'"),1);
 const editedBatch=crypto.randomUUID();
 await db.query("insert into storage.objects(bucket_id,name) values('microdata-pdfs',$1)",[editedBatch+'/'+newFile.sha256+'.pdf']);
 await attest(editedBatch,newFile);
 await login('admin');
 const changed={...newFile,pieces:[{...newFile.pieces[0],raw:['dados do cliente'],correctionReason:'Conferência de teste',normalized:{...newFile.pieces[0].normalized,cliente:'Cliente corrigido'}}]};
 await scalar('select public.stage_import($1,$2)',[editedBatch,JSON.stringify([changed])]);
 assert.equal(await scalar("select count(*)::int from public.audit_logs where action='correct_extraction' and entity_id=$1",[editedBatch]),1);
 assert.deepEqual(await scalar("select i.raw_data->'points' from public.import_items i join public.import_files f on f.id=i.file_id where f.import_id=$1",[editedBatch]),[]);
 const inventory=await scalar('select public.inventory_aging($1)',['tear']);
 assert.equal(inventory.pieces,process.env.TEST_PRIVATE_PDFS?31:0);
 const event=crypto.randomUUID();
 const sourceOrder=crypto.randomUUID();
 const manifest={event_id:event,source_project:'dbtoakjitjbddfjyknaj',schema_version:1,
  source_import_id:crypto.randomUUID(),source_actor_id:crypto.randomUUID(),source_kind:'live_import',file:{sha256:hash,name:'sintetico.pdf'},
  items:[{source_order_id:sourceOrder}]};
 const manifestHash='f'.repeat(64),nonce=crypto.randomUUID(),sent=new Date().toISOString();
 const startIntegration='select public.receive_kanban_begin($1,$2,$3,$4)';
 await assert.rejects(()=>scalar(startIntegration,[manifest,manifestHash,nonce,sent]),/permission denied/);
 await db.exec('reset role');
 await db.query("insert into storage.objects(bucket_id,name) values('microdata-pdfs',$1)",[event+'/'+hash+'.pdf']);
 await db.exec('set role service_role');
 assert.deepEqual(await scalar(startIntegration,[manifest,manifestHash,nonce,sent]),{receipt:null});
 assert.deepEqual(await scalar(startIntegration,[manifest,manifestHash,nonce,sent]),{error:'REPLAY'});
 assert.deepEqual(await scalar(startIntegration,[manifest,hash,crypto.randomUUID(),sent]),{error:'EVENT_CHANGED'});
 const technicalPiece={...piece,codigo_barras:'123456789001099'};
 const technicalFile={...file,pieces:[{...file.pieces[0],normalized:technicalPiece}]};
 const scope=[{source_order_id:sourceOrder,codigo_barras:technicalPiece.codigo_barras,source_page:1,source_region:1}];
 const commitIntegration='select public.receive_kanban_commit($1,$2,$3,$4)';
 const receipt=await scalar(commitIntegration,[manifest,manifestHash,technicalFile,JSON.stringify(scope)]);
 assert.equal(receipt.state,'synced');
 assert.equal(receipt.counts.novas,1);
 assert.deepEqual(await scalar(startIntegration,[manifest,manifestHash,crypto.randomUUID(),sent]),{receipt});
 assert.deepEqual(await scalar(commitIntegration,[manifest,manifestHash,technicalFile,JSON.stringify(scope)]),receipt);
 await db.exec('reset role');
 assert.equal(await scalar("select count(*)::int from public.audit_logs where entity_id=$1 and source_system='kanban' and actor_id is null",[event]),1);
 }finally{await db.close();}
});
