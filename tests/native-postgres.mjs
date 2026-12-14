import EmbeddedPostgres from '../.local-postgres/node_modules/embedded-postgres/dist/index.js';
import { cp,readFile,readdir,mkdtemp } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

const base=fileURLToPath(new URL('../.local-postgres/',import.meta.url));
const directory=await mkdtemp(join(base,'cluster-'));
const password=crypto.randomUUID();
const server=new EmbeddedPostgres({
 databaseDir:directory,user:'postgres',password,port:55471,persistent:true,
 postgresFlags:['-c','listen_addresses=127.0.0.1'],
 onLog:()=>{},onError:message=>console.error(String(message)),
});
const clients=[];
const fingerprint="select jsonb_build_object('pieces',(select count(*) from public.fabric_pieces),'inspections',(select count(*) from public.inspections),'audit',(select count(*) from public.audit_logs),'receipts',(select count(*) from private.operation_keys),'daily',(select jsonb_agg(d order by day_key) from private.completion_daily d)) as data";
let backupExpected;
try{
 await server.initialise();
 await server.start();
 async function connection(){
  const client=server.getPgClient('postgres','127.0.0.1');
  await client.connect();clients.push(client);return client;
 }
 const master=await connection();
 await master.query(await readFile(new URL('./support/supabase-stubs.sql',import.meta.url),'utf8'));
 const migrations=new URL('../supabase/migrations/',import.meta.url);
 for(const file of (await readdir(migrations)).sort())await master.query(await readFile(new URL(file,migrations),'utf8'));
 const id=()=>crypto.randomUUID();
 const admin=await seedActor(0,'admin');
 const terminals=[];
 for(let i=1;i<=10;i++)terminals.push(await seedActor(i,'revisor'));
 async function seedActor(index,role){
  const uid=id();
  await master.query('insert into auth.users values($1)',[uid]);
  await master.query('insert into auth.sessions values($1,$1)',[uid]);
  await master.query('insert into public.profiles(id,login,full_name,role,must_change_password) values($1,$2,$2,$3,false)',[uid,'syntetico'+index,role]);
  const machine=(await master.query('insert into public.machines(code,name) values($1,$1) returning id',['R'+index])).rows[0].id;
  const client=await connection();
  await client.query("select set_config('request.jwt.claim.sub',$1,false)",[uid]);await client.query('set role authenticated');
  return {uid,machine,client};
 }
 const call=async (actor,fn,args)=>Object.values((await actor.client.query('select public.'+fn+'('+args.map((_,i)=>'$'+(i+1)).join(',')+')',args)).rows[0])[0];
 const start=(actor,piece,machine=actor.machine,key=id())=>call(actor,'inspection_action',['start',piece,{machine_id:machine,machine_confirmed:true},key]);
 const action=(actor,op,target,data,key=id())=>call(actor,'inspection_action',[op,target,data,key]);
 const fixture=(barcode,page=1)=>({normalized:{codigo_barras:barcode,tear:'01',artigo:'0001',situacao_microdata:'000',cor:'01',batidas:8.5,descricao_artigo:'Tecido',descricao_completa:'Tecido cru',metragem_prevista:42,item:'1',numero_peca:'1',ligamento_tear:'TELA',pagina_origem:page,posicao_na_pagina:1},raw:[],yarns:[],issues:[],selected:true});
 async function stage(codes){
  const batch=id(),hash='a'.repeat(64);
  const file={sha256:hash,name:'synthetic.pdf',page_count:codes.length,pieces:codes.map((code,i)=>fixture(code,i+1))};
  for(const row of file.pieces)row.normalized.arquivo_origem=file.name;
  await master.query("insert into storage.objects(bucket_id,name) values('microdata-pdfs',$1)",[batch+'/'+hash+'.pdf']);
  await master.query('select public.attest_import_file($1,$2,$3,$4)',[admin.uid,batch,hash,JSON.stringify(file)]);
  await call(admin,'stage_import',[batch,JSON.stringify([file])]);
  return batch;
 }
 const codes=Array.from({length:25},(_,i)=>String(904000000000000+i));
 await call(admin,'commit_import',[await stage(codes),id()]);
 const pieces=(await master.query('select id from public.fabric_pieces order by codigo_barras')).rows.map(row=>row.id);
 const other=await connection();await other.query("select set_config('request.jwt.claim.sub',$1,false)",[terminals[0].uid]);await other.query('set role authenticated');
 const sameReviewer={...terminals[0],client:other};
 const winner=async (label,promises)=>{
  const results=await Promise.allSettled(promises);
  const accepted=results.filter(x=>x.status==='fulfilled');
  assert.equal(accepted.length,1,label+' '+results.map(x=>x.status==='rejected'?x.reason.message:'ok').join(', '));
  return accepted[0].value.inspection;
 };
 async function cancel(row){
  await action(admin,'cancel',row.id,{reason:'Encerramento do caso sintético'});
 }
 await cancel(await winner('dez terminais, mesma peça',terminals.map(t=>start(t,pieces[0]))));
 await cancel(await winner('mesma revisadeira',terminals.map((t,i)=>start(t,pieces[i+1],admin.machine))));
 await cancel(await winner('mesmo revisor',[start(terminals[0],pieces[1]),start(sameReviewer,pieces[2],terminals[1].machine)]));
 const key=id();
 const retried=await Promise.all([start(terminals[0],pieces[3],terminals[0].machine,key),start(sameReviewer,pieces[3],terminals[0].machine,key)]);
 assert.deepEqual(retried[0],retried[1]);await cancel(retried[0].inspection);
 const inspection=(await start(terminals[0],pieces[4])).inspection;
 const reason=(await master.query("select id from public.pause_reasons where code='SHIFT_END'")).rows[0].id;
 const outcome=await winner('pausar e finalizar',[
  action(terminals[0],'pause',inspection.id,{reason_id:reason}),
  action(sameReviewer,'finish',inspection.id,{actual_meters:100,quality:false}),
 ]);
 if(outcome.status==='paused')await cancel(outcome);
 const pause=(await start(terminals[0],pieces[5])).inspection;
 await action(terminals[0],'pause',pause.id,{reason_id:reason});
 const resumed=await winner('retomar ou iniciar',[
  action(terminals[0],'resume',pause.id,{machine_id:terminals[0].machine,machine_confirmed:true}),
  start(sameReviewer,pieces[6]),
 ]);
 await cancel(resumed);
 if(resumed.id!==pause.id)await cancel(pause);
 const transferred=(await start(terminals[0],pieces[20])).inspection;
 const priority=(await master.query("select id from public.pause_reasons where code='PRIORITY_CHANGE'")).rows[0].id;
 const transferData={machine_id:terminals[1].machine,machine_confirmed:true,reason:'Transferência sintética'};
 await action(terminals[0],'pause',transferred.id,{reason_id:priority});
 await assert.rejects(()=>action(terminals[1],'resume',transferred.id,transferData),/transferência exige autorização/);
 await action(terminals[0],'resume',transferred.id,{machine_id:terminals[0].machine,machine_confirmed:true});
 await action(terminals[0],'pause',transferred.id,{reason_id:reason});
 const acceptedTransfer=(await action(terminals[1],'resume',transferred.id,transferData)).inspection;
 assert.equal(acceptedTransfer.started_by,terminals[0].uid);
 assert.equal(acceptedTransfer.current_reviewer_id,terminals[1].uid);
 assert.equal(acceptedTransfer.current_machine_id,terminals[1].machine);
 await cancel(acceptedTransfer);
 const raceCode='904000000000090';
 const first=await stage([raceCode]);
 const second=await stage([raceCode]);
 const adminParallel=await connection();await adminParallel.query("select set_config('request.jwt.claim.sub',$1,false)",[admin.uid]);await adminParallel.query('set role authenticated');
 const [a,b]=await Promise.all([
  call(admin,'commit_import',[first,id()]),call({...admin,client:adminParallel},'commit_import',[second,id()]),
  call(terminals[0],'request_piece_registration',[raceCode,terminals[0].machine,id()]),
 ]);
 assert.equal(a.novas+b.novas,1);assert.equal(a.iguais+b.iguais,1);
 assert.equal((await master.query("select count(*)::int n from public.pcp_requests where status='pending'")).rows[0].n,0);
 assert.equal((await master.query("select count(*)::int n from public.inspection_segments where ended_at is null")).rows[0].n,0);
 assert.equal((await master.query("select count(*)::int n from public.inspection_pauses where ended_at is null")).rows[0].n,0);
 const raceBatch=id(),raceHash='b'.repeat(64),racePath=raceBatch+'/'+raceHash+'.pdf';
 const raceFile={sha256:raceHash,name:'synthetic.pdf',page_count:1,pieces:[fixture('904000000000091')]};
 raceFile.pieces[0].normalized.arquivo_origem=raceFile.name;
 await master.query("insert into storage.objects(bucket_id,name,created_at) values('microdata-pdfs',$1,now()-interval '8 days')",[racePath]);
 await master.query('select public.attest_import_file($1,$2,$3,$4)',[admin.uid,raceBatch,raceHash,JSON.stringify(raceFile)]);
 const otherAdmin={...admin,client:adminParallel};
 const [staged,claimed]=await Promise.allSettled([
  call(admin,'stage_import',[raceBatch,JSON.stringify([raceFile])]),call(otherAdmin,'claim_orphan_pdf',[racePath]),
 ]);
 assert.equal(claimed.status,'fulfilled');
 assert.equal(Number(staged.status==='fulfilled')+Number(claimed.value===true),1);
 if(staged.status==='rejected')assert.match(staged.reason.message,/validação do original pendente/);
 console.log('Concorrência: 7 cenários aprovados, incluindo 10 terminais e corrida entre importação e PCP.');
 console.log('Transferência: tomada após fim de turno aprovada e tomada após mudança de prioridade rejeitada.');
 console.log('Proteção de originais: staging e reserva de limpeza foram mutuamente exclusivos.');
 if(process.env.TEST_BENCHMARK==='1'){
  const source=(await master.query('select id from public.import_items limit 1')).rows[0].id;
  await master.query(`
   insert into public.fabric_pieces(codigo_barras,tear,artigo,situacao_microdata,cor,batidas,descricao_artigo,descricao_completa,metragem_prevista,item,numero_peca,ligamento_tear,source_item_id)
   select (920000000000000+g)::text,'01','0001','000','01',12,'Sintético','Sintético',50,'1','1','TELA',$1
   from generate_series(1,100000) g
  `,[source]);
  await master.query(`
   insert into public.inspections(piece_id,started_by,current_reviewer_id,current_machine_id,finished_by,status,started_at,finished_at,expected_meters,actual_meters,is_second_quality,is_current_result,piece_snapshot)
   select id,$1,$1,$2,$1,'completed',now()-interval '30 minutes',now(),50,50,false,false,to_jsonb(p)
   from public.fabric_pieces p where codigo_barras like '920%'
  `,[admin.uid,admin.machine]);
  await master.query(`
   insert into public.inspection_segments(inspection_id,reviewer_id,machine_id,started_at,ended_at)
   select id,current_reviewer_id,current_machine_id,started_at,started_at+interval '15 minutes' from public.inspections where piece_snapshot->>'codigo_barras' like '920%'
   union all
   select id,current_reviewer_id,current_machine_id,started_at+interval '20 minutes',finished_at from public.inspections where piece_snapshot->>'codigo_barras' like '920%'
  `);
  await master.query("update public.inspections set is_current_result=true where piece_snapshot->>'codigo_barras' like '920%'");
  await master.query('analyze');
  const day=(await master.query("select ((now() at time zone 'America/Sao_Paulo')::date)::text as local_day")).rows[0].local_day;
  const ready=await call(admin,'dashboard_summary',[day,day]);
  assert.ok(ready.pieces>=100000&&ready.net_hours>=41666,'Rollup sem todo o conjunto sintético.');
  const metric=async(label,fn,waves)=>{
   const values=[];const sample=async client=>{const start=performance.now();await fn(client);return performance.now()-start;};
   const cold=await sample(terminals[0]);
   for(let i=0;i<waves;i++)values.push(...await Promise.all(terminals.map(sample)));
   values.sort((a,b)=>a-b);
   const pct=p=>Math.round(values[Math.ceil(p*values.length)-1]*100)/100;
   console.log(JSON.stringify({label,cold_ms:Math.round(cold*100)/100,n:values.length,p50:pct(.5),p95:pct(.95),p99:pct(.99)}));
  };
  await metric('barcode',actor=>call(actor,'find_piece_by_barcode',['920000000099999']),10);
  await metric('dashboard',actor=>call(actor,'dashboard_summary',[day,day]),3);
  const admins=[];
  for(let i=0;i<terminals.length;i++){
   const c=await connection();await c.query("select set_config('request.jwt.claim.sub',$1,false)",[admin.uid]);await c.query('set role authenticated');admins.push({...admin,client:c});
  }
  await metric('start + cancel',async actor=>{
   const row=pieces[7+terminals.indexOf(actor)];
   const started=await start(actor,row);
   await action(admins[terminals.indexOf(actor)],'cancel',started.inspection.id,{reason:'Benchmark'});
  },5);
  const plan=await master.query("explain (analyze,buffers) select id from public.fabric_pieces where codigo_barras='920000000099999' and deleted_at is null");
  console.log(plan.rows.map(row=>row['QUERY PLAN']).join('\n'));
 }
 if(process.env.TEST_RESTORE==='1'){
  backupExpected=(await master.query(fingerprint)).rows[0].data;
  await master.query('checkpoint');
 }
}finally{
 await Promise.allSettled(clients.map(client=>client.end()));
 await server.stop().catch(()=>{});
}
if(backupExpected){
 const restoredDirectory=await mkdtemp(join(base,'restore-'));
 await cp(directory,restoredDirectory,{recursive:true});
 const restored=new EmbeddedPostgres({databaseDir:restoredDirectory,user:'postgres',password,port:55472,persistent:true,
  postgresFlags:['-c','listen_addresses=127.0.0.1'],onLog:()=>{},onError:message=>console.error(String(message))});
 let verified;
 try{
  await restored.start();verified=restored.getPgClient('postgres','127.0.0.1');await verified.connect();
  assert.deepEqual((await verified.query(fingerprint)).rows[0].data,backupExpected);
  console.log('Cópia física restaurada e conferida em segundo cluster local.');
 }finally{await verified?.end();await restored.stop().catch(()=>{});}
}
