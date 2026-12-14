import {PGlite} from '@electric-sql/pglite';
import {readFile,readdir} from 'node:fs/promises';
import {performance} from 'node:perf_hooks';

const rows=100_000;
const completed=10_000;
const runs=100;
const actor='00000000-0000-4000-8000-000000000001';
const machine='00000000-0000-4000-8000-000000000002';
const migrationRoot=new URL('../supabase/migrations/',import.meta.url);
const migrations=(await readdir(migrationRoot)).sort();
const db=new PGlite();

async function measure(label){
 const result={search:[],start:[],dashboard:[]};
 const run=async(key,sql,values)=>{
  const start=performance.now();
  const data=await db.query(sql,values);
  result[key].push(performance.now()-start);
  return data.rows[0].result;
 };
 for(let i=0;i<runs+15;i++){
  await db.exec('begin');
  try{
   const code=String(800000000000000+completed+1+((i*7919)%(rows-completed)));
   const piece=await run('search','select public.find_piece_by_barcode($1) result',[code]);
   if(piece.status!=='waiting'||!piece.piece?.id)throw new Error('Fixture não encontrada');
   await run('start',"select public.inspection_action('start',$1,$2,$3) result",[
    piece.piece.id,{machine_id:machine,machine_confirmed:true},crypto.randomUUID(),
   ]);
   const dashboard=await run('dashboard',"select public.dashboard_summary(current_date-29,current_date) result",[]);
   if(dashboard.pieces!==completed)throw new Error('Revisões sintéticas esperadas não constam no dashboard');
  }finally{await db.exec('rollback');}
 }
 const timings=Object.fromEntries(Object.entries(result).map(([name,values])=>{
  const ordered=values.slice(15).sort((a,b)=>a-b);
  return [name,Object.fromEntries([50,95,99].map(p=>[`p${p}`,Number(ordered[Math.ceil(ordered.length*p/100)-1].toFixed(2))]))];
 }));
 console.log(JSON.stringify({label,pieces:rows,completed,iterations:runs,unit:'ms',timings}));
}

try{
 await db.exec(await readFile(new URL('./support/supabase-stubs.sql',import.meta.url),'utf8'));
 for(const name of migrations.filter(name=>name<'20261215000000'))await db.exec(await readFile(new URL(name,migrationRoot),'utf8'));
 await db.exec(`insert into auth.users(id) values('${actor}');
  insert into auth.sessions values('${actor}','${actor}');
  insert into public.profiles(id,login,full_name,role,must_change_password) values('${actor}','benchmark','Benchmark','revisor',false);
  insert into public.machines(id,code,name) values('${machine}','B1','Benchmark');
  with lot as (insert into public.imports(created_by,status,parser_version) values('${actor}','committed','benchmark') returning id),
  file as (insert into public.import_files(import_id,original_name,storage_path,sha256) select id,'sintetico.pdf','benchmark.pdf',repeat('0',64) from lot returning id),
  item as (insert into public.import_items(file_id,page_no,block_no,raw_data,normalized_data) select id,1,1,'{}','{}' from file returning id)
  insert into public.fabric_pieces(codigo_barras,tear,artigo,situacao_microdata,cor,batidas,descricao_artigo,descricao_completa,metragem_prevista,item,numero_peca,ligamento_tear,source_item_id)
  select (800000000000000+n)::text,'B01','001','000','001',8.5,'Teste','Teste',10,'1','1','TELA',item.id
  from item cross join generate_series(1,${rows}) n;
  insert into public.inspections(piece_id,started_by,current_reviewer_id,current_machine_id,finished_by,status,started_at,finished_at,
   expected_meters,actual_meters,is_second_quality,piece_snapshot,is_current_result)
  select id,'${actor}','${actor}','${machine}','${actor}','completed',finished-interval '10 minutes',finished,10,10,false,'{}',true
  from (select id,now()-make_interval(days=>(row_number() over(order by codigo_barras)%28)::int) finished
   from public.fabric_pieces order by codigo_barras limit ${completed}) seed;
  analyze;
  set request.jwt.claim.sub='${actor}'; set role authenticated;`);
 await measure('V1');
 await db.exec('reset role');
 for(const name of migrations.filter(name=>name>='20261215000000'))await db.exec(await readFile(new URL(name,migrationRoot),'utf8'));
 await db.exec('set role authenticated');
 await measure('V1.1');
}finally{await db.close();}
