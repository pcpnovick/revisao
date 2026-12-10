import {useEffect,useRef,useState} from 'react';
import type {FormEvent,ReactNode} from 'react';
import {Barcode, LayoutGrid, ChartNoAxesCombined, ClipboardList, FileUp, LogOut, Settings, History, Users} from 'lucide-react';
import type {Session} from '@supabase/supabase-js';
import {account,clearDrafts,configured,dateTime,db,explain,meters,requestKey,rpc,states} from './api';
import type {Machine,PauseReason,Profile,Scan} from './api';
import {decimal,limits} from './microdata';
import './style.css';
import {createRoot} from 'react-dom/client';

const logo=import.meta.env.BASE_URL+'logo-ecosimple.webp';
const pages=[
 ['terminal','Terminal',Barcode],['abertos','Apontamentos em aberto',ClipboardList],['gestao','Gestão visual',LayoutGrid],
 ['historico','Histórico',History],['producao','Produção',ChartNoAxesCombined],['qualidade','Qualidade',ChartNoAxesCombined],
 ['paradas','Paradas',ChartNoAxesCombined],['relatorios','Relatórios',ClipboardList],
 ['importar','Importar OPs',FileUp],['pecas','Peças / OPs',Barcode],['pcp','Solicitações PCP',ClipboardList],
 ['usuarios','Usuários',Users],['revisadeiras','Revisadeiras',Settings],['motivos','Motivos de parada',Settings],
 ['auditoria','Auditoria',History],['configuracoes','Configurações',Settings],
] as const;

function useTask(){
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const running=useRef(false);
 async function run(task:()=>Promise<void>){
  if(running.current)return;
  running.current=true;setBusy(true);setError('');
  try{await task();}catch(e){setError(explain(e));}finally{running.current=false;setBusy(false);}
 }
 return {busy,error,run};
}
function Notice({error}:{error:string}){return error?<p role="alert" className="alert">{error}</p>:null}
function Panel({children}:{children:ReactNode}){return <section className="panel padded stack">{children}</section>}
function useRead<T>(load:()=>Promise<T>,deps:unknown[]){
 const [data,setData]=useState<T>();const [error,setError]=useState('');
 useEffect(()=>{
  let active=true;setError('');
  void load().then(value=>{if(active)setData(value);},e=>{if(active)setError(explain(e));});
  return()=>{active=false;};
 },deps);
 return {data,error};
}
async function list<T>(table:string,columns='*',page=0,order='id'){
 const {data,error}=await db.from(table).select(columns).order(order,{ascending:false}).range(page*25,page*25+24);
 if(error)throw error;
 return data as unknown as T[];
}

async function references<T>(table:string,columns:string){
 const {data,error}=await db.from(table).select(columns).eq('active',true).order('code').limit(200);
 if(error)throw error;
 return data as unknown as T[];
}
function App(){
 const [session,setSession]=useState<Session|null>();
 const [hash,setHash]=useState(location.hash);
 const [online,setOnline]=useState(navigator.onLine);
 const [refresh,setRefresh]=useState(0);
 const {data:profile,error}=useRead(async()=>{
  if(!session)return null;
  const {data,error}=await db.from('profiles').select('*').eq('id',session.user.id).single();
  if(error)throw error;
  return data as Profile;
 },[session?.user.id,refresh]);
 useEffect(()=>{
  void db.auth.getSession().then(({data})=>setSession(data.session));
  const {data:{subscription}}=db.auth.onAuthStateChange((_event,next)=>setSession(next));
  const route=()=>setHash(location.hash);
  const network=()=>{setOnline(navigator.onLine);if(navigator.onLine)setRefresh(n=>n+1);};
  addEventListener('hashchange',route);addEventListener('online',network);addEventListener('offline',network);
  return()=>{subscription.unsubscribe();removeEventListener('hashchange',route);removeEventListener('online',network);removeEventListener('offline',network);};
 },[]);
 async function logout(){clearDrafts();await db.auth.signOut({scope:'local'});location.hash='';}
 if(!configured)return <div className="login"><div className="login-panel"><img src={logo} alt="Ecosimple"/><h1>Revisão</h1><Notice error="Configure a URL e a chave publicável do ambiente Supabase."/></div></div>;
 if(session===undefined)return <p className="empty">Carregando sessão…</p>;
 if(!session)return <Login/>;
 if(error||profile?.active===false)return <div className="login"><div className="login-panel"><Notice error={error||'Conta desativada.'}/><button onClick={()=>void logout()}>Sair</button></div></div>;
 if(!profile||profile.id!==session.user.id)return <p className="empty">Carregando perfil…</p>;
 if(profile.must_change_password)return <Password logout={logout} done={()=>setRefresh(n=>n+1)}/>;
 const allowed=profile.role==='admin'?pages:pages.slice(0,8);
 const [route,title]=allowed.find(([path])=>hash.split('?')[0]==='#/'+path)??(profile.role==='admin'?pages[2]:pages[0]);
 return <div className="shell"><aside className="sidebar"><div className="brand"><img src={logo} alt="Ecosimple"/></div>
 <nav aria-label="Menu principal">{allowed.map(([path,label,Icon])=><button key={path} title={label} aria-label={label} aria-current={path===route?'page':undefined} className={path===route?'active':''} onClick={()=>{location.hash='/'+path;}}><Icon size={18}/><span>{label}</span></button>)}</nav></aside>
 <div><header className="top"><span className="crumb">Revisão / {title}</span><div className="identity"><strong>{profile.full_name}</strong><button aria-label="Sair" onClick={()=>void logout()}><LogOut size={16}/></button></div></header>
 <main className="workspace"><h1>{title}</h1>{!online&&<Notice error="Sem conexão. Reconecte para registrar operações."/>}
 <Screen key={profile.id+route} route={route} actor={profile} refresh={refresh} online={online}/></main></div></div>;
}
function Login(){
 const task=useTask();
 const [login,setLogin]=useState('');const [password,setPassword]=useState('');
 function submit(e:FormEvent){e.preventDefault();void task.run(async()=>{
  if(!/^[a-z0-9._-]{3,40}$/i.test(login.trim()))throw new Error('Login ou senha inválidos.');
  const {error}=await db.auth.signInWithPassword({email:account(login),password});
  if(error)throw new Error('Não foi possível entrar. Confira o login e a senha ou tente novamente.');
 });}
 return <div className="login"><form className="login-panel" onSubmit={submit}><img src={logo} alt="Ecosimple"/><h1>Revisão de tecidos</h1>
 <label>Login<input autoFocus required autoComplete="username" value={login} onChange={e=>setLogin(e.target.value)}/></label>
 <label>Senha<input required type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)}/></label>
 <Notice error={task.error}/><button className="primary" disabled={task.busy}>Entrar</button></form></div>;
}
function Password({done,logout}:{done:()=>void;logout:()=>Promise<void>}){
 const task=useTask();const [password,setPassword]=useState('');const [confirm,setConfirm]=useState('');
 return <div className="login"><form className="login-panel" onSubmit={e=>{e.preventDefault();void task.run(async()=>{
  if(password!==confirm)throw new Error('As senhas precisam ser iguais.');
  const {error}=await db.functions.invoke('users',{body:{action:'change',password}});
  if(error)throw error;done();
 });}}><img src={logo} alt="Ecosimple"/><h1>Troque sua senha</h1><label>Nova senha<input type="password" autoComplete="new-password" minLength={12} required value={password} onChange={e=>setPassword(e.target.value)}/></label>
 <label>Confirme a senha<input type="password" autoComplete="new-password" required value={confirm} onChange={e=>setConfirm(e.target.value)}/></label><Notice error={task.error}/><button className="primary" disabled={task.busy}>Salvar senha</button><button type="button" onClick={()=>void logout()}>Sair</button></form></div>;
}
function Screen({route,actor,refresh,online}:{route:string;actor:Profile;refresh:number;online:boolean}){
 if(route==='terminal')return <Terminal actor={actor} online={online}/>;
 if(['gestao','abertos'].includes(route))return <Board open={route==='abertos'} refresh={refresh}/>;
 if(['producao','qualidade','paradas','relatorios'].includes(route))return <Dashboard route={route} admin={actor.role==='admin'}/>;
 if(route==='importar')return <Importer actor={actor}/>;
 return <Records route={route} actor={actor}/>;
}

const describe=(name:string,value:ReactNode)=><div key={name}><dt>{name}</dt><dd>{value||'—'}</dd></div>;
function Terminal({actor,online}:{actor:Profile;online:boolean}){
 const task=useTask();
 const {data:machines,error:machineError}=useRead(()=>references<Machine>('machines','id,code,name'),[]);
 const {data:reasons}=useRead(()=>references<PauseReason>('pause_reasons','id,name,requires_details'),[]);
 const [machine,setMachine]=useState(localStorage.getItem('revisao-machine')||'');
 const [code,setCode]=useState(new URLSearchParams(location.hash.split('?')[1]).get('codigo')||'');
 const [confirmed,setConfirmed]=useState(false);
 const [scan,setScan]=useState<Scan>();const [notice,setNotice]=useState('');
 const [reason,setReason]=useState('');const [details,setDetails]=useState('');
 const [actual,setActual]=useState('');const [quality,setQuality]=useState('');const [qualityReason,setQualityReason]=useState('');const [observations,setObservations]=useState('');
 const [transfer,setTransfer]=useState('');const [clock,setClock]=useState(Date.now());
 const input=useRef<HTMLInputElement>(null);
 const lookup=async(barcode:string)=>{setScan(await rpc<Scan>('find_piece_by_barcode',{code:barcode.trim()}));};
 useEffect(()=>{if(code)void task.run(()=>lookup(code));},[]);
 useEffect(()=>{if(!scan?.inspection)return;const timer=setInterval(()=>setClock(Date.now()),1000);return()=>clearInterval(timer);},[scan?.inspection]);
 function act(operation:string,target:string,data:Record<string,unknown>){void task.run(async()=>{
  const args={operation,target,data};const key=requestKey(actor.id,operation,args);
  await rpc('inspection_action',{...args,request_id:key.id});key.done();
  if(operation==='finish'){
   setNotice('Revisão concluída · '+code+' · '+meters(decimal(actual)));setScan(undefined);setCode('');setActual('');setQuality('');setQualityReason('');setObservations('');input.current?.focus();
  }else await lookup(code);
 });}
 const p=scan?.piece;const i=scan?.inspection;const validMachine=machines?.some(m=>m.id===machine);
 const canOperate=i&&(i.reviewer_id===actor.id||actor.role==='admin');
 const inactive=task.busy||!online;const actualNumber=decimal(actual);
 const [clockOffset,setClockOffset]=useState(0);
 useEffect(()=>{if(scan){setClockOffset(Date.parse(scan.server_time)-Date.now());setClock(Date.now());}},[scan]);
 const minutes=i?Math.max(0,Math.floor((clock+clockOffset-Date.parse(i.started_at))/60000)):0;
 return <div className="terminal stack"><Panel>
 <label>Revisadeira<select value={validMachine?machine:''} onChange={e=>{setMachine(e.target.value);setConfirmed(false);localStorage.setItem('revisao-machine',e.target.value);}}><option value="">Selecione</option>{machines?.map(m=><option key={m.id} value={m.id}>{m.code} · {m.name}</option>)}</select></label>
 <form className="scan stack" onSubmit={e=>{e.preventDefault();setScan(undefined);setNotice('');void task.run(()=>lookup(code));}}>
 <label>OP / Código de barras<input ref={input} autoFocus required autoComplete="off" value={code} onChange={e=>{setCode(e.target.value);setScan(undefined);}}/></label><button className="primary" disabled={inactive}>{task.busy?'Aguarde…':'Buscar peça'}</button></form>
 <Notice error={task.error||machineError}/>{notice&&<p role="status" className="success">{notice}</p>}
 {scan&&!scan.found&&<><p className="alert">Peça não cadastrada. Solicite ao PCP o cadastro da peça.</p><button disabled={inactive||!validMachine} onClick={()=>void task.run(async()=>{
  const args={code:code.trim(),machine};const key=requestKey(actor.id,'pcp',args);const result=await rpc<{found:boolean}>('request_piece_registration',{...args,request_id:key.id});key.done();
  if(result.found)await lookup(code);else setNotice('Solicitação registrada para o PCP.');
 })}>Solicitar cadastro ao PCP</button></>}
 </Panel>{p&&<Panel><div className="title"><h2>{p.descricao_completa}</h2><span className="tag">{states[scan.status||'waiting']}</span></div>
 <dl className="facts">{[
  describe('Código',p.codigo_barras),describe('Cliente',p.cliente),describe('Pedido',p.pedido),describe('Tear',p.tear),describe('Artigo',p.artigo),describe('Cor',p.cor),describe('SIT.',p.situacao_microdata),
  describe('Item / Peça',p.item+' / '+p.numero_peca),describe('Ligamento',p.ligamento_tear),describe('Previsto',meters(p.metragem_prevista)),
  describe('Consulta',dateTime(scan.server_time)),describe('Pausa',i?.pause_reason),describe('Realizado',meters(i?.actual_meters)),
  ...(i&&['running','paused'].includes(scan.status||'')?[describe('Tempo decorrido',minutes+' min')]:[])
 ]}</dl>
 {p.metragem_prevista===0&&<p className="alert">Metragem prevista zero na ficha de origem.</p>}
 {(scan.status==='waiting'||scan.status==='paused'||scan.reinspection)&&<label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> Confirme que a revisadeira está disponível e a peça está posicionada.</label>}
 {(scan.status==='waiting'||scan.status==='completed'&&scan.reinspection)&&<button className="primary" disabled={inactive||!confirmed||!validMachine} onClick={()=>act('start',p.id,{machine_id:machine,machine_confirmed:confirmed})}>Iniciar revisão</button>}
 {scan.status==='paused'&&i&&<>{!canOperate&&<label>Justificativa da transferência<input value={transfer} onChange={e=>setTransfer(e.target.value)}/></label>}
 <button className="primary" disabled={inactive||!confirmed||!validMachine||(!canOperate&&!transfer.trim())} onClick={()=>act('resume',i.id,{machine_id:machine,machine_confirmed:confirmed,reason:transfer})}>{canOperate?'Retomar':'Assumir e retomar'}</button></>}
 {scan.status==='running'&&i&&canOperate&&<>
 <form className="stack" onSubmit={e=>{e.preventDefault();act('pause',i.id,{reason_id:reason,details});}}><h2>Pausar revisão</h2>
 <label>Motivo<select required value={reason} onChange={e=>setReason(e.target.value)}><option value="">Selecione</option>{reasons?.map(r=><option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
 <label>Detalhes<input required={reasons?.find(r=>r.id===reason)?.requires_details} value={details} onChange={e=>setDetails(e.target.value)}/></label><button disabled={inactive}>Pausar</button></form>
 <form className="stack" onSubmit={e=>{e.preventDefault();if(actualNumber===null||actualNumber<=0)return;
  const difference=Math.abs(actualNumber-p.metragem_prevista);
  if(p.metragem_prevista>0&&difference/p.metragem_prevista>.1&&!window.confirm('A diferença supera 10%. Confirma a metragem?'))return;
  act('finish',i.id,{actual_meters:actualNumber,quality:quality==='yes',quality_reason:qualityReason,observations});
 }}><h2>Finalizar revisão</h2>
 <label>Metros revisados<input inputMode="decimal" required value={actual} onChange={e=>setActual(e.target.value)} aria-invalid={!!actual&&(actualNumber===null||actualNumber<=0)}/></label>
 {actualNumber!==null&&<small>Diferença de {meters(Math.abs(actualNumber-p.metragem_prevista))}</small>}
 <label>Segunda qualidade?<select required value={quality} onChange={e=>{setQuality(e.target.value);setQualityReason('');}}><option value="">Selecione</option><option value="no">Não</option><option value="yes">Sim</option></select></label>
 {quality==='yes'&&<label>Motivo da segunda qualidade<input required value={qualityReason} onChange={e=>setQualityReason(e.target.value)}/></label>}
 <label>Observações<textarea value={observations} onChange={e=>setObservations(e.target.value)}/></label>
 <button className="primary" disabled={inactive||!actualNumber||!quality}>Finalizar</button></form></>}
 </Panel>}</div>;
}
interface Card {codigo_barras:string;descricao_completa:string;cliente:string;pedido:string;artigo:string;metragem_prevista:number;actual_meters:number|null;machine:string|null;reviewer:string|null;pause_reason:string|null}
function Board({open,refresh}:{open:boolean;refresh:number}){
 const [search,setSearch]=useState('');const [filter,setFilter]=useState('');const [days,setDays]=useState(30);
 const [live,setLive]=useState(0);
 useEffect(()=>{
  let timer:ReturnType<typeof setTimeout>;
  const invalidate=()=>{clearTimeout(timer);timer=setTimeout(()=>setLive(n=>n+1),250);};
  const channel=db.channel('revisao:board',{config:{private:true}}).on('broadcast',{event:'changed'},invalidate).subscribe(status=>{if(status==='SUBSCRIBED')invalidate();});
  return()=>{clearTimeout(timer);void db.removeChannel(channel);};
 },[]);
 return <><form className="toolbar" onSubmit={e=>{e.preventDefault();setFilter(search.trim());}}><label>Buscar peça<input value={search} maxLength={120} onChange={e=>setSearch(e.target.value)} placeholder="Código, artigo, cliente ou pedido"/></label>
 {!open&&<label>Concluídas nos últimos dias<input type="number" min="1" max="366" required value={days} onChange={e=>setDays(+e.target.value)}/></label>}<button>Aplicar</button></form>
 <div className="board">{(open?['running','paused']:['waiting','running','paused','completed']).map(state=><Column key={state+filter+days} state={state} search={filter} days={days} revision={refresh+live}/>)}</div></>;
}
function Column({state,search,days,revision}:{state:string;search:string;days:number;revision:number}){
 const [page,setPage]=useState(0);
 const {data,error}=useRead(()=>rpc<{rows:Card[];count:number;meters:number}>('operational_board',{state,search,days,page_number:page}),[state,search,days,page,revision]);
 return <section className="column"><header className="column-head"><div><h2>{states[state]}</h2><span className="count">{data?.count??'—'}</span></div><div>{state==='completed'?'Realizado':'Previsto'} <strong>{meters(data?.meters)}</strong></div></header>
 <div className="column-body"><Notice error={error}/>{!data&&!error&&<small>Carregando…</small>}
 {data?.rows.length===0&&<p className="empty">Nenhuma peça.</p>}
 {data?.rows.map(card=><article className="card" key={card.codigo_barras}><a href={'#/terminal?codigo='+encodeURIComponent(card.codigo_barras)}>{card.codigo_barras}</a><strong>{card.descricao_completa}</strong>
 <span>{card.cliente} · {card.pedido}</span><small>{[card.machine,card.reviewer,card.pause_reason].filter(Boolean).join(' · ')}</small>
 <div className="card-foot">{card.artigo}<strong>{meters(card.actual_meters??card.metragem_prevista)}</strong></div></article>)}</div>
 <div className="pager"><button disabled={page===0} onClick={()=>setPage(page-1)}>Anterior</button><button disabled={!data||(page+1)*25>=data.count} onClick={()=>setPage(page+1)}>Próxima</button></div></section>;
}

interface Summary {pieces:number;meters:number;expected:number;second_pieces:number;second_meters:number;net_hours:number;productivity:number|null;trend:{day:string;pieces:number;meters:number;second_meters:number|null}[];pauses:{reason:string;seconds:number}[]}
const isoDay=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo'}).format(new Date());
function Dashboard({route,admin}:{route:string;admin:boolean}){
 const today=isoDay();const [first,setFirst]=useState(today);const [last,setLast]=useState(today);
 const [range,setRange]=useState([today,today]);
 const {data,error}=useRead(()=>rpc<Summary>('dashboard_summary',{first_day:range[0],last_day:range[1]}),range);
 const num=(value:number|null|undefined)=>value==null?'—':Number(value).toLocaleString('pt-BR',{maximumFractionDigits:2});
 const share=(value:number,total:number)=>total?num(value*100/total)+'%':'—';
 const exportTask=useTask();
 function exportExcel(){void exportTask.run(async()=>{
  if(!data)return;
  const {Workbook}=await import('exceljs');const workbook=new Workbook();const sheet=workbook.addWorksheet('Produção');
  sheet.addRow(['ECOSIMPLE Revisão',...range]);sheet.addRow(['Data','Peças','Metros','Metros segunda']);
  for(const row of data.trend)sheet.addRow([row.day,row.pieces,row.meters,row.second_meters??0]);
  sheet.addRow(['Total',data.pieces,data.meters,data.second_meters]);
  const buffer=await workbook.xlsx.writeBuffer();const url=URL.createObjectURL(new Blob([new Uint8Array(buffer)]));const a=document.createElement('a');a.href=url;a.download='ecosimple-revisao.xlsx';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 });}
 return <><form className="toolbar" onSubmit={e=>{e.preventDefault();setRange([first,last]);}}><label>Data inicial<input type="date" value={first} required onChange={e=>setFirst(e.target.value)}/></label><label>Data final<input type="date" value={last} min={first} required onChange={e=>setLast(e.target.value)}/></label><button className="primary">Aplicar período</button></form>
 <Notice error={error||exportTask.error}/>{!data&&!error&&<p>Carregando indicadores…</p>}{data&&<>
 <div className="metrics">{(route==='qualidade'?[
  ['Peças de primeira',num(data.pieces-data.second_pieces)],['Peças de segunda',num(data.second_pieces)],['% peças de segunda',share(data.second_pieces,data.pieces)],['% metros de segunda',share(data.second_meters,data.meters)]
 ]:route==='paradas'?[['Horas de espera das peças',num(data.pauses.reduce((sum,x)=>sum+x.seconds/3600,0))]]:[
  ['Peças concluídas',num(data.pieces)],['Metros revisados',meters(data.meters)],['Metros previstos',meters(data.expected)],['Horas líquidas do grupo concluído',num(data.net_hours)],['Produtividade (m/h)',num(data.productivity)]
 ]).map(([label,value])=><article key={label} className="panel padded"><small>{label}</small><strong>{value}</strong></article>)}</div>
 <Panel>{route==='paradas'?<><h2>Espera por motivo</h2>{data.pauses.map(p=><p key={p.reason}>{p.reason} · {num(p.seconds/3600)} h</p>)}{!data.pauses.length&&<p>Sem dados para o período.</p>}</>:<>
 <h2>Conclusões por dia</h2>{data.trend.map(row=><div key={row.day} className="metric-row"><span>{row.day.split('-').reverse().join('/')}</span><span>{row.pieces} peças</span><span>{meters(row.meters)}</span><span>Segunda · {meters(row.second_meters??0)}</span></div>)}{!data.trend.length&&<p>Sem dados para o período.</p>}</>}
 {route==='relatorios'&&admin&&<div className="actions"><button disabled={exportTask.busy} onClick={exportExcel}>Exportar Excel</button><button onClick={()=>window.print()}>Imprimir relatório / PDF</button></div>}</Panel></>}</>;
}

type Parsed=Awaited<ReturnType<typeof import('./pdf').readMicrodata>>;
function Importer({actor}:{actor:Profile}){
 const task=useTask();const [files,setFiles]=useState<Parsed[]>([]);const [progress,setProgress]=useState('');const [result,setResult]=useState<Record<string,number>>();
 const [batch,setBatch]=useState<string>();const [search,setSearch]=useState('');const [page,setPage]=useState(0);
 const controller=useRef<AbortController>(null);
 function read(incoming:FileList){void task.run(async()=>{
  if(incoming.length>limits.files)throw new Error('Selecione até 10 arquivos.');
  setFiles([]);setResult(undefined);setBatch(undefined);setPage(0);
  const abort=new AbortController();controller.current=abort;
  try{
   const {readMicrodata}=await import('./pdf');const parsed:Parsed[]=[];
   for(const file of incoming) parsed.push(await readMicrodata(file,(p,t)=>setProgress(file.name+' · '+p+'/'+t),abort.signal));
   setFiles(parsed.filter((value,index)=>parsed.findIndex(p=>p.sha256===value.sha256)===index));
  }finally{controller.current=null;setProgress('');}
 });}
 const selected=files.flatMap(f=>f.pieces).filter(p=>p.selected);
 const rows=files.flatMap((f,fi)=>f.pieces.map((p,pi)=>({p,fi,pi}))).filter(({p})=>JSON.stringify(p.normalized).toLowerCase().includes(search.toLowerCase()));
 function commit(){void task.run(async()=>{
  let id=batch;
  if(!id){
   id=crypto.randomUUID();
   for(const f of files){
    const {error}=await db.storage.from('microdata-pdfs').upload(id+'/'+f.sha256+'.pdf',f.file,{contentType:'application/pdf'});
    if(error)throw error;
   }
   await rpc('stage_import',{batch:id,files:files.map(({file:_,...f})=>f)});setBatch(id);
  }
  const key=requestKey(actor.id,'import',id);
  setResult(await rpc('commit_import',{batch:id,request_id:key.id}));key.done();
 });}
 return <><Panel><label className="upload" onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();read(e.dataTransfer.files);}}><FileUp size={32}/> Solte os PDFs do Microdata ou selecione arquivos<input type="file" multiple accept="application/pdf,.pdf" disabled={task.busy} onChange={e=>{if(e.target.files)read(e.target.files);e.target.value='';}}/></label>
 <Notice error={task.error}/>{progress&&<p role="status">{progress}</p>}{progress&&<button onClick={()=>controller.current?.abort()}>Cancelar leitura</button>}</Panel>
 {files.length>0&&<Panel><h2>Prévia do lote</h2><p>{selected.length} fichas selecionadas · {meters(selected.reduce((sum,p)=>sum+(p.normalized.metragem_prevista??0),0))}</p>
 <label>Filtrar fichas<input value={search} onChange={e=>{setSearch(e.target.value);setPage(0);}}/></label>
 <div className="table-scroll"><table><thead><tr><th>Incluir</th><th>Código</th><th>Descrição</th><th>Metros</th><th>Validação</th></tr></thead><tbody>
 {rows.slice(page*20,page*20+20).map(({p,fi,pi})=><tr key={fi+'-'+pi}><td><input type="checkbox" aria-label={'Incluir '+p.normalized.codigo_barras} checked={p.selected} disabled={!!batch||task.busy||p.issues.some(i=>i.severity==='error')} onChange={e=>{const checked=e.target.checked;setFiles(old=>old.map((f,i)=>i!==fi?f:{...f,pieces:f.pieces.map((row,j)=>j!==pi?row:{...row,selected:checked})}));}}/></td>
 <td>{p.normalized.codigo_barras}</td><td>{p.normalized.descricao_completa}</td><td>{meters(p.normalized.metragem_prevista)}</td><td>{p.issues.map(i=>i.message).join(' ')||'Válida'}</td></tr>)}
 </tbody></table></div>
 <div className="pager"><button disabled={!page} onClick={()=>setPage(page-1)}>Anterior</button><button disabled={(page+1)*20>=rows.length} onClick={()=>setPage(page+1)}>Próxima</button></div>
 <button className="primary" disabled={task.busy||!!result||!selected.length||!navigator.onLine} onClick={commit}>{task.busy?'Processando…':'Confirmar importação'}</button>
 {result&&<p className="success">{result.novas} novas · {result.iguais} iguais · {result.conflitos} conflitos · {result.omitidas} omitidas · {meters(result.metros_novos)}</p>}</Panel>}</>;
}
const fields:Record<string,{table:string;order?:string;columns:Record<string,string>}>={
 historico:{table:'inspections',columns:{status:'Estado',started_at:'Início',finished_at:'Fim',expected_meters:'Previsto',actual_meters:'Realizado',is_second_quality:'Segunda qualidade'}},
 pecas:{table:'fabric_pieces',columns:{codigo_barras:'Código',descricao_completa:'Descrição',tear:'Tear',cliente:'Cliente',pedido:'Pedido',metragem_prevista:'Previsto'}},
 pcp:{table:'pcp_requests',columns:{barcode:'Código',status:'Estado',occurrences:'Ocorrências',created_at:'Recebida'}},
 usuarios:{table:'profiles',columns:{login:'Login',full_name:'Nome',role:'Perfil',active:'Ativo',must_change_password:'Troca de senha'}},
 revisadeiras:{table:'machines',columns:{code:'Código',name:'Nome',location:'Local',active:'Ativa'}},
 motivos:{table:'pause_reasons',columns:{code:'Código',name:'Motivo',requires_details:'Detalhes obrigatórios',active:'Ativo'}},
 auditoria:{table:'audit_logs',columns:{created_at:'Data',action:'Ação',entity_type:'Objeto',entity_id:'ID',reason:'Justificativa'}},
 configuracoes:{table:'app_settings',order:'key',columns:{key:'Configuração',value:'Valor'}},
};
function Records({route,actor}:{route:string;actor:Profile}){
 const f=fields[route];const kind=({pecas:'piece',pcp:'pcp',revisadeiras:'machine',motivos:'reason'} as Record<string,string>)[route];
 const [menu,setMenu]=useState<{id:string;label:string}>();const [explanation,setExplanation]=useState('');
 const [page,setPage]=useState(0);const [version,setVersion]=useState(0);const task=useTask();
 const {data,error}=useRead(()=>list<Record<string,unknown>>(f.table,Object.keys(f.columns).join(',')+(f.order?'':',id'),page,f.order),[route,page,version]);
 function render(key:string,value:unknown){
  if(value==null)return '—';if(typeof value==='boolean')return value?'Sim':'Não';
  if(key.endsWith('_at')&&typeof value==='string')return dateTime(value);
  if(key.includes('meters')||key==='metragem_prevista')return meters(Number(value));
  return states[String(value)]??String(value);
 }
 return <><Panel><Notice error={error||task.error}/>{!data&&!error&&<p>Carregando…</p>}
 {data?.length===0&&<p>Nenhum registro.</p>}{!!data?.length&&<div className="table-scroll"><table><thead><tr>{Object.values(f.columns).map(label=><th key={label}>{label}</th>)}{kind&&<th>Ações</th>}</tr></thead>
 <tbody>{data.map(row=><tr key={String(row.id??row.key)}>{Object.keys(f.columns).map(key=><td key={key}>{render(key,row[key])}</td>)}{kind&&<td><button disabled={row.active===false||kind==='pcp'&&row.status!=='pending'||kind==='reason'&&row.code==='OTHER'} onClick={()=>{setExplanation('');setMenu({id:String(row.id),label:String(row.codigo_barras??row.barcode??row.name)});}}>{kind==='pcp'?'Cancelar solicitação':'Arquivar'}</button></td>}</tr>)}</tbody></table></div>}
 <div className="pager"><button disabled={!page} onClick={()=>setPage(page-1)}>Anterior</button><button disabled={data?.length!==25} onClick={()=>setPage(page+1)}>Próxima</button></div></Panel>
 {menu&&<Panel><h2>{kind==='pcp'?'Cancelar solicitação':'Arquivar registro'} · {menu.label}</h2>
 <form className="stack" onSubmit={e=>{e.preventDefault();void task.run(async()=>{
  const args={kind,target:menu.id,reason:explanation.trim()};const key=requestKey(actor.id,'archive',args);
  await rpc('archive_record',{...args,request_id:key.id});key.done();setMenu(undefined);setVersion(v=>v+1);
 });}}><label>Justificativa<input required value={explanation} onChange={e=>setExplanation(e.target.value)}/></label>
 <div className="actions"><button type="button" onClick={()=>setMenu(undefined)}>Voltar</button><button className="primary" disabled={task.busy||!explanation.trim()}>Confirmar</button></div></form></Panel>}
 {actor.role==='admin'&&['revisadeiras','motivos','usuarios'].includes(route)&&<Panel><h2>Novo cadastro</h2><form className="form-grid" onSubmit={e=>{e.preventDefault();const form=e.currentTarget;const data=Object.fromEntries(new FormData(form));void task.run(async()=>{
  if(route==='usuarios'){const {error}=await db.functions.invoke('users',{body:{...data,action:'create'}});if(error)throw error;}
  else await rpc('create_reference',{kind:f.table,code:String(data.code),name:String(data.name),extra:String(data.extra??''),details:data.details==='on'});
  form.reset();setVersion(n=>n+1);
 });}}>
 <label>{route==='usuarios'?'Login':'Código'}<input required name={route==='usuarios'?'login':'code'}/></label>
 <label>Nome<input required name={route==='usuarios'?'full_name':'name'}/></label>
 {route==='usuarios'?<><label>Senha inicial<input type="password" autoComplete="new-password" name="password" required minLength={12}/></label><label>Perfil<select name="role"><option value="revisor">Revisor</option><option value="admin">Admin</option></select></label></>:route==='motivos'?<label><input type="checkbox" name="details"/> Exigir detalhes</label>:<label>Local<input name="extra"/></label>}
 <button className="primary" disabled={task.busy}>Cadastrar</button></form></Panel>}</>;
}
createRoot(document.getElementById('root')!).render(<App/>);
