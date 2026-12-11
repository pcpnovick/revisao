import { useState } from 'react';
import type { FormEvent } from 'react';
import { dateTime,db,explain,meters,rpc,states } from './api';
import { saveWorkbook } from './spreadsheet';

type Value=string|number;
interface Table { title:string; columns:string[]; rows:Value[][] }
interface Result { title:string; generated:string; filter:string; tables:Table[]; count:number; total:number|null; incomplete:boolean }
type Kind='running'|'paused'|'waiting'|'pcp'|'trace';
const kinds:Record<Kind,string>={running:'Revisões em execução',paused:'Peças pausadas',waiting:'Peças aguardando',pcp:'Solicitações PCP pendentes',trace:'Rastreabilidade por código'};
interface Snapshot {codigo_barras:string;artigo:string;cliente:string|null;descricao_completa:string;metragem_prevista:number;tear:string}
interface QueueItem extends Snapshot {machine:string|null;reviewer:string|null;pause_reason:string|null;started_at:string|null}
const maximum=1000;
const displayDate=(value:string|null)=>value?dateTime(value):'—';
const displayText=(value:string|null)=>value??'—';

export default function OperationalReports(){
 const [kind,setKind]=useState<Kind>('running');
 const [search,setSearch]=useState('');
 const [progress,setProgress]=useState(-1);
 const [error,setError]=useState('');
 const [result,setResult]=useState<Result>();
 const [exporting,setExporting]=useState(false);

 async function generate(event:FormEvent){
  event.preventDefault();if(progress>=0)return;
  setProgress(0);setError('');setResult(undefined);
  try{
   const filter=search.trim();
   const generated=dateTime(new Date().toISOString());
   const title=kinds[kind];
   if(kind==='trace'){
    interface Source {file:string;page:number;block:number;print_date:string|null;imported_at:string|null;official_order:string|null;parser:string}
    interface Review {status:string;started_at:string;finished_at:string|null;actual_meters:number|null;is_second_quality:boolean|null;machine:string;reviewer:string;is_current_result:boolean;deleted_at:string|null}
    interface Yarn {kind:string;position:number;sequence:string|null;fio:string;descricao:string;lote:string|null;quantidade:number|null}
    const {piece,source,reviews,yarns}=await rpc<{piece:Snapshot;source:Source;reviews:Review[];yarns:Yarn[]}>('traceability_report',{code:filter});
    setResult({title,generated,filter,count:1,total:piece.metragem_prevista,incomplete:reviews.length===100||yarns.length===200,tables:[
     {title:'Ficha e origem',columns:['Campo','Valor'],rows:[
      ['Código',piece.codigo_barras],['OP oficial',displayText(source.official_order)],['Artigo',piece.artigo],['Cliente',displayText(piece.cliente)],
      ['Tear',piece.tear],['Descrição',piece.descricao_completa],['Previsto (m)',piece.metragem_prevista],
      ['Arquivo',source.file],['Página',source.page],['Posição',source.block],['Impressão',source.print_date?.split('-').reverse().join('/')??'—'],
      ['Importado em',displayDate(source.imported_at)],['Parser',source.parser],
     ]},
     {title:'Histórico da peça',columns:['Estado','Início','Fim','Revisor final','Revisadeira','Realizado (m)','Qualidade','Resultado oficial'],rows:reviews.map(r=>[
      r.deleted_at?'Arquivada':states[r.status],dateTime(r.started_at),displayDate(r.finished_at),r.reviewer,r.machine,r.actual_meters??'—',
      r.is_second_quality===null?'—':r.is_second_quality?'Segunda':'Primeira',r.is_current_result&&!r.deleted_at?'Sim':'Não',
     ])},
     {title:'Fios da origem atual',columns:['Tipo','Posição','Sequência','Fio','Descrição','Lote','Quantidade'],rows:yarns.map(y=>[
      y.kind==='warp'?'Urdume':'Trama',y.position,displayText(y.sequence),y.fio,y.descricao,displayText(y.lote),y.quantidade??'—',
     ])},
    ]});return;
   }
   if(kind==='pcp'){
    const rows:Value[][]=[];let count=0;
    for(let offset=0;offset<maximum;offset+=100){
     const query=db.from('pcp_requests').select('barcode,occurrences,created_at,last_requested_at',{count:'exact'}).eq('status','pending');
     if(filter)query.eq('barcode',filter);
     const {data,error,count:total}=await query.order('created_at',{ascending:false}).order('id').range(offset,offset+99);
     if(error)throw error;
     count=total??rows.length;
     rows.push(...data.map(row=>[String(row.barcode),Number(row.occurrences),dateTime(row.created_at),dateTime(row.last_requested_at)]));
     setProgress(rows.length);
     if(data.length<100||rows.length>=count)break;
    }
    setResult({title,generated,filter,count,total:null,incomplete:rows.length<count,tables:[{title,columns:['Código','Ocorrências','Recebida em','Última solicitação'],rows}]});return;
   }
   const rows:Value[][]=[];
   let cursor:string|null=null,count=0,total=0;
   for(let offset=0;offset<maximum;offset+=25){
    const page:{rows:QueueItem[];count:number;meters:number;next_cursor:string|null}=await rpc('board_page',{state:kind,search:filter,days:30,filters:{},cursor_code:cursor});
    count=page.count;total=page.meters;cursor=page.next_cursor;
    rows.push(...page.rows.map(row=>[
     row.codigo_barras,row.artigo,displayText(row.cliente),row.tear,row.metragem_prevista,
     displayText(row.machine),displayText(row.reviewer),displayDate(row.started_at),displayText(row.pause_reason),
    ]));
    setProgress(rows.length);
    if(!cursor||page.rows.length<25||rows.length>=count)break;
   }
   setResult({title,generated,filter,count,total,incomplete:rows.length<count,tables:[{title,columns:['Código','Artigo','Cliente','Tear','Previsto (m)','Revisadeira','Revisor','Início','Motivo da pausa'],rows}]});
  }catch(err){setError(explain(err));}
  finally{setProgress(-1);}
 }

 async function excel(){
  if(!result||exporting)return;
  setExporting(true);setError('');
  try{
   await saveWorkbook('ecosimple-revisao-'+kind+'.xlsx',[
    {name:'Resumo',rows:[['ECOSIMPLE Revisão',result.title],['Gerado em',result.generated],['Filtro',result.filter||'Todos'],['Total de registros',result.count],['Total previsto (m)',result.total??'—'],['Detalhes completos',result.incomplete?'Não':'Sim']]},
    ...result.tables.map((table,index)=>({name:'Detalhes '+(index+1),rows:[table.columns,...table.rows]})),
   ]);
  }catch(err){setError(explain(err));}
  finally{setExporting(false);}
 }

 return <div className="stack">
  <form className="toolbar" onSubmit={generate}><label>Tipo de relatório<select value={kind} disabled={progress>=0} onChange={event=>{setKind(event.target.value as Kind);setResult(undefined);}}>
   {Object.entries(kinds).map(([code,title])=><option key={code} value={code}>{title}</option>)}
  </select></label>
  <label>{kind==='trace'||kind==='pcp'?'Código de barras':'Buscar por código, artigo, cliente ou pedido'}<input required={kind==='trace'} value={search} maxLength={120} onChange={event=>setSearch(event.target.value)}/></label>
  <button className="primary" disabled={progress>=0}>Gerar relatório</button></form>
  {error&&<p role="alert" className="alert">{error}</p>}
  {progress>=0&&<p role="status">Consultando registros · {progress}</p>}
  {result&&<section className="panel padded stack">
   <header className="print-report"><img src={import.meta.env.BASE_URL+'logo-ecosimple.webp'} alt="Ecosimple"/></header>
   <h2>{result.title}</h2>
   <p>Gerado em {result.generated} · Filtro {result.filter||'Todos'}</p>
   <p>{result.count} registro(s){result.total!==null?' · '+meters(result.total)+' previstos':''}</p>
   {result.incomplete&&<p className="alert">O detalhamento alcançou o limite da consulta. Os totais de inventário correspondem ao conjunto filtrado.</p>}
   {result.tables.map(table=><div key={table.title} className="stack"><h3>{table.title}</h3>{table.rows.length===0?<p>Sem dados.</p>:<div className="table-scroll"><table>
    <thead><tr>{table.columns.map(c=><th key={c}>{c}</th>)}</tr></thead>
    <tbody>{table.rows.map((row,i)=><tr key={i}>{row.map((value,j)=><td key={j}>{typeof value==='number'?value.toLocaleString('pt-BR'):value}</td>)}</tr>)}</tbody>
   </table></div>}</div>)}
   <div className="actions"><button disabled={exporting} onClick={()=>void excel()}>Exportar Excel</button><button onClick={()=>window.print()}>Imprimir / PDF</button></div>
  </section>}
 </div>;
}
