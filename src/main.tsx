import {createContext,lazy,Suspense,useContext,useEffect,useRef,useState} from 'react';
import type {FormEvent,ReactNode} from 'react';
import {Barcode, LayoutGrid, ChartNoAxesCombined, ClipboardList, FileUp, LogOut, Settings, History, Users} from 'lucide-react';
import type {Session} from '@supabase/supabase-js';
import {account,clearDrafts,configured,dateTime,db,explain,meters,requestKey,rpc,states} from './api';
import type {Machine,PauseReason,Profile} from './api';
import type {Scan} from './schemas';
import {decimal,limits} from './microdata';
import './style.css';
import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider,useQuery} from '@tanstack/react-query';
import {HashRouter,useLocation,useNavigate} from 'react-router-dom';
import {saveWorkbook} from './spreadsheet';

const logo=import.meta.env.BASE_URL+'logo-ecosimple.webp';
const cache=new QueryClient({defaultOptions:{queries:{staleTime:15_000,gcTime:60_000,retry:false,networkMode:'always'}}});
const QueryActor=createContext('public');
const ProductionChart=lazy(()=>import('./Charts').then(module=>({default:module.ProductionChart})));
const PauseChart=lazy(()=>import('./Charts').then(module=>({default:module.PauseChart})));
const OperationalReports=lazy(()=>import('./OperationalReports'));
const settingNames:Record<string,string>={concluded_days:'Dias de concluídas no quadro',variance_percent:'Alerta de divergência (%)',long_running_hours:'Alerta de revisão em execução (horas)',long_paused_hours:'Alerta de peça pausada (horas)'};
async function appSettings(){
 const result=await list<{key:string;value:number}>('app_settings','key,value',0,'key');
 return Object.fromEntries(result.map(row=>[row.key,row.value]));
}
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
function useRead<T>(name:string,load:()=>Promise<T>,deps:unknown[]){
 const scope=useContext(QueryActor);
 const {data,error}=useQuery({queryKey:[scope,name,...deps],queryFn:load});
 return {data,error:error?explain(error):''};
}
function useLiveRevision(actor:string|undefined){
 useEffect(()=>{
  if(!actor)return;
  let boardTimer:ReturnType<typeof setTimeout>,pcpTimer:ReturnType<typeof setTimeout>;
  const boardChanged=()=>{clearTimeout(boardTimer);boardTimer=setTimeout(()=>{
   void cache.invalidateQueries({queryKey:[actor,'board-page']});
   void cache.invalidateQueries({queryKey:[actor,'dashboard']});
   void cache.invalidateQueries({queryKey:[actor,'inventory-aging']});
   void cache.invalidateQueries({queryKey:[actor,'machines']});
  },250);};
  const pcpChanged=()=>{clearTimeout(pcpTimer);pcpTimer=setTimeout(()=>{
   void cache.invalidateQueries({queryKey:[actor,'pcp-inbox']});
   void cache.invalidateQueries({queryKey:['public','pending-pcp',actor]});
  },250);};
  const channel=db.channel('revisao:board',{config:{private:true}})
   .on('broadcast',{event:'inventory_changed'},boardChanged)
   .on('broadcast',{event:'pcp_changed'},pcpChanged)
   .subscribe(status=>{if(status==='SUBSCRIBED'){boardChanged();pcpChanged();}});
  return()=>{clearTimeout(boardTimer);clearTimeout(pcpTimer);void db.removeChannel(channel);};
 },[actor]);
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
 const location=useLocation();const navigate=useNavigate();
 const [online,setOnline]=useState(navigator.onLine);
 const [refresh,setRefresh]=useState(0);
 const {data:profile,error}=useRead('profile',async()=>{
  if(!session)return null;
  const [{data,error},activeSession]=await Promise.all([db.from('profiles').select('*').eq('id',session.user.id).maybeSingle(),rpc<boolean>('current_session_is_active',{})]);
  if(error)throw error;
  if(!data)throw new Error('Seu perfil na Revisão ainda precisa ser vinculado. Fale com o administrador.');
  if(!activeSession&&data.active)throw new Error('Sessão encerrada. Entre novamente.');
  return data as Profile;
 },[session?.user.id,refresh]);
 const ready=Boolean(session&&profile?.id===session.user.id&&profile.active&&!profile.must_change_password);
 useLiveRevision(ready?session?.user.id:undefined);
 const {data:pending}=useRead('pending-pcp',async()=>{
  if(!ready||profile?.role!=='admin')return 0;
  const {count,error}=await db.from('pcp_requests').select('id',{count:'exact',head:true}).eq('status','pending');
  if(error)throw error;
  return count??0;
 },[session?.user.id,ready,profile?.role,refresh]);
 useEffect(()=>{
  void db.auth.getSession().then(({data})=>setSession(data.session));
  const {data:{subscription}}=db.auth.onAuthStateChange((event,next)=>{
   if(event==='SIGNED_OUT'){clearDrafts();cache.clear();}
   setSession(next);
  });
  const network=()=>{setOnline(navigator.onLine);if(navigator.onLine)setRefresh(n=>n+1);};
  addEventListener('online',network);addEventListener('offline',network);
  return()=>{subscription.unsubscribe();removeEventListener('online',network);removeEventListener('offline',network);};
 },[]);
 async function logout(){clearDrafts();cache.clear();await db.auth.signOut({scope:'local'});navigate('/',{replace:true});}
 if(!configured)return <div className="login"><div className="login-panel"><img src={logo} alt="Ecosimple"/><h1>Revisão</h1><Notice error="Configure a URL e a chave publicável do ambiente Supabase."/></div></div>;
 if(session===undefined)return <p className="empty">Carregando sessão…</p>;
 if(!session)return <Login/>;
 if(error||profile?.active===false)return <div className="login"><div className="login-panel"><Notice error={error||'Conta desativada.'}/><button onClick={()=>void logout()}>Sair</button></div></div>;
 if(!profile||profile.id!==session.user.id)return <p className="empty">Carregando perfil…</p>;
 if(profile.must_change_password)return <Password logout={logout} done={()=>setRefresh(n=>n+1)}/>;
 const allowed=profile.role==='admin'?pages:pages.slice(0,8);
 const [route,title]=allowed.find(([path])=>location.pathname==='/'+path)??(profile.role==='admin'?pages[2]:pages[0]);
 return <div className="shell"><aside className="sidebar"><div className="brand"><img src={logo} alt="Ecosimple"/></div>
 <nav aria-label="Menu principal">{allowed.map(([path,label,Icon])=><button key={path} title={label} aria-label={path==='pcp'&&pending?label+' · '+pending+' pendentes':label} aria-current={path===route?'page':undefined} className={path===route?'active':''} onClick={()=>navigate('/'+path)}><Icon size={18}/><span>{label}{path==='pcp'&&pending?' · '+pending:''}</span></button>)}</nav></aside>
 <div><header className="top"><span className="crumb">Revisão / {title}</span><div className="identity"><strong>{profile.full_name}</strong><button aria-label="Sair" onClick={()=>void logout()}><LogOut size={16}/></button></div></header>
 <main className="workspace"><h1>{title}</h1>{!online&&<Notice error="Sem conexão. Reconecte para registrar operações."/>}
 <QueryActor.Provider value={profile.id}><Screen key={profile.id+route} route={route} actor={profile} refresh={refresh} online={online}/></QueryActor.Provider></main></div></div>;
}
function Login(){
 const task=useTask();
 const [login,setLogin]=useState('');const [password,setPassword]=useState('');
 function submit(e:FormEvent){e.preventDefault();void task.run(async()=>{
  const email=account(login);
  if(!email)throw new Error('Login ou senha inválidos.');
  const {error}=await db.auth.signInWithPassword({email,password});
  if(error)throw new Error('Não foi possível entrar. Confira o login e a senha ou tente novamente.');
 });}
 return <div className="login"><form className="login-panel" onSubmit={submit}><img src={logo} alt="Ecosimple"/><h1>Revisão de tecidos</h1>
 <label>Login ou e-mail<input autoFocus required autoComplete="username" value={login} onChange={e=>setLogin(e.target.value)}/></label>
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
 if(route==='terminal')return <Terminal actor={actor} online={online} refresh={refresh}/>;
 if(['gestao','abertos'].includes(route))return <Board open={route==='abertos'} refresh={refresh}/>;
 if(route==='relatorios'&&actor.role==='admin')return <Reports/>;
 if(['producao','qualidade','paradas','relatorios'].includes(route))return <Dashboard route={route} admin={false}/>;
 if(route==='importar')return <Importer actor={actor}/>;
 return <Records route={route} actor={actor}/>;
}
function Reports(){
 const [view,setView]=useState('geral');
 const views={geral:'Relatório geral',maquina:'Por revisadeira',indicadores:'Indicadores',operacional:'Inventário e rastreabilidade'};
 return <><div className="toolbar">{Object.entries(views).map(([value,label])=><button key={value} className={view===value?'primary':''} aria-pressed={view===value} onClick={()=>setView(value)}>{label}</button>)}</div>
 {view==='operacional'?<Suspense fallback={<p>Carregando relatórios…</p>}><OperationalReports/></Suspense>:view==='indicadores'?<Dashboard route="relatorios" admin/>:<MachineProductionReport byMachine={view==='maquina'}/>}</>;
}

type ProductionTotals={pieces:number;meters:number;expected:number;second_pieces:number;second_meters:number;net_hours:number;productivity:number|null};
type ReportMachine={id:string;code:string;name:string;active:boolean};
type MachineProductionData={totals:ProductionTotals;machines:(ReportMachine&ProductionTotals)[];daily:({day_key:string}&ProductionTotals)[]};
const productionColumns=['Grupo','Peças','Previsto (m)','Revisado (m)','Peças de segunda','Segunda (m)','Horas líquidas','m/h'];
const productionValues=(r:ProductionTotals)=>[r.pieces,r.expected,r.meters,r.second_pieces,r.second_meters,r.net_hours,r.productivity];
const productionNumber=(value:number|null)=>value==null?'—':Number(value).toLocaleString('pt-BR',{maximumFractionDigits:2});
const reportMachineLabel=(machine:ReportMachine)=>`${machine.code} · ${machine.name}${machine.active?'':' (inativa)'}`;

function MachineProductionReport({byMachine}:{byMachine:boolean}){
 const today=isoDay();
 const [filters,setFilters]=useState({first:today,last:today,machine:''});
 const [scope,setScope]=useState(filters);
 const task=useTask();
 const {data:machines,error:machineError}=useRead('report-machines',async()=>{
  const {data,error}=await db.from('machines').select('id,code,name,active').order('code').order('id');
  if(error)throw error;
  return data as ReportMachine[];
 },[]);
 const {data,error}=useRead('machine-production-report',()=>rpc<MachineProductionData>('machine_production_report',{
  first_day:scope.first,last_day:scope.last,machine:scope.machine||null,
 }),[scope.first,scope.last,scope.machine]);
 const chosen=machines?.find(machine=>machine.id===scope.machine);
 const machineText=scope.machine?(chosen?reportMachineLabel(chosen):'Revisadeira selecionada'):'Todas as revisadeiras';
 const title=byMachine?'Produção por revisadeira':'Relatório geral de produção';
 const rows=byMachine?(data?.machines??[]).map(row=>({key:row.id,label:reportMachineLabel(row),values:productionValues(row)})):
  (data?.daily??[]).map(row=>({key:row.day_key,label:row.day_key.split('-').reverse().join('/'),values:productionValues(row)}));
 function exportReport(){if(!data)return;void task.run(()=>saveWorkbook('ecosimple-producao.xlsx',[
  {name:'Resumo',rows:[[title],['De',scope.first],['Até',scope.last],['Revisadeira',machineText],productionColumns,['Total',...productionValues(data.totals).map(value=>value??'—')]]},
  {name:byMachine?'Por revisadeira':'Por dia',rows:[productionColumns,...rows.map(row=>[row.label,...row.values.map(value=>value??'—')])]},
 ]));}
 return <><form className="toolbar" onSubmit={event=>{event.preventDefault();setScope(filters);}}>
  <label>Data inicial<input type="date" value={filters.first} required onChange={event=>setFilters({...filters,first:event.target.value})}/></label>
  <label>Data final<input type="date" value={filters.last} min={filters.first} required onChange={event=>setFilters({...filters,last:event.target.value})}/></label>
  <label>Revisadeira<select value={filters.machine} onChange={event=>setFilters({...filters,machine:event.target.value})}>
   <option value="">Todas as revisadeiras</option>{machines?.map(machine=><option key={machine.id} value={machine.id}>{reportMachineLabel(machine)}</option>)}
  </select></label><button className="primary">Aplicar filtros</button></form>
  <Notice error={machineError||error||task.error}/>{!data&&!error&&<p role="status">Carregando relatório…</p>}
  {data&&<Panel><h2>{title}</h2><p>{scope.first.split('-').reverse().join('/')} a {scope.last.split('-').reverse().join('/')} · {machineText}</p>
   <p>Peças, metros e horas líquidas da revisão concluída são atribuídos à revisadeira final.</p>
   <div className="table-scroll"><table><thead><tr>{productionColumns.map((column,index)=><th scope="col" key={column}>{index===0?(byMachine?'Revisadeira':'Data'):column}</th>)}</tr></thead>
   <tbody>{rows.map(row=><tr key={row.key}><th scope="row">{row.label}</th>{row.values.map((value,index)=><td key={index}>{productionNumber(value)}</td>)}</tr>)}</tbody>
   <tfoot><tr><th scope="row">Total</th>{productionValues(data.totals).map((value,index)=><td key={index}>{productionNumber(value)}</td>)}</tr></tfoot></table></div>
   {!rows.length&&<p>Sem revisões concluídas para os filtros aplicados.</p>}
   <div className="actions"><button type="button" disabled={task.busy} onClick={exportReport}>Exportar Excel</button><button type="button" onClick={()=>window.print()}>Imprimir relatório / PDF</button></div>
  </Panel>}
 </>;
}

const describe=(name:string,value:ReactNode)=><div key={name}><dt>{name}</dt><dd>{value||'—'}</dd></div>;
function Terminal({actor,online,refresh}:{actor:Profile;online:boolean;refresh:number}){
 const task=useTask();
 const {data:machines,error:machineError}=useRead('machines',()=>rpc<(Machine&{busy:boolean})[]>('terminal_resources',{}),[refresh]);
 const {data:reasons}=useRead('pause-reasons',()=>references<PauseReason>('pause_reasons','id,name,requires_details'),[]);
 const {data:settings}=useRead('settings',appSettings,[]);
 const {data:inbox}=useRead('pcp-inbox',()=>rpc<{id:string;barcode:string;resolved_at:string}[]>('pcp_inbox',{}),[refresh]);
 const [seen,setSeen]=useState<string[]>([]);
 const resolved=inbox?.find(message=>!seen.includes(message.id));
 const [machine,setMachine]=useState(localStorage.getItem('revisao-machine')||'');
 const location=useLocation();
 const [code,setCode]=useState(new URLSearchParams(location.search).get('codigo')||'');
 const [confirmed,setConfirmed]=useState(false);
 const [scan,setScan]=useState<Scan>();const [notice,setNotice]=useState('');
 const [reason,setReason]=useState('');const [details,setDetails]=useState('');
 const [actual,setActual]=useState('');const [quality,setQuality]=useState('');const [qualityReason,setQualityReason]=useState('');const [observations,setObservations]=useState('');
 const [transfer,setTransfer]=useState('');const [clock,setClock]=useState(Date.now());
 const [adminReason,setAdminReason]=useState('');
 const input=useRef<HTMLInputElement>(null);
 const lookup=async(barcode:string)=>{
  const [{scanSchema},payload]=await Promise.all([import('./schemas'),rpc<unknown>('find_piece_by_barcode',{code:barcode.trim()})]);
  const result=scanSchema.safeParse(payload);
  if(!result.success)throw new Error('A resposta da consulta está fora do formato esperado.');
  setScan(result.data);
 };
 useEffect(()=>{if(code)void task.run(()=>lookup(code));},[]);
 useEffect(()=>{if(!scan?.inspection)return;const timer=setInterval(()=>setClock(Date.now()),1000);return()=>clearInterval(timer);},[scan?.inspection]);
 const draftId=scan?.inspection?.id;
 const draftKey=draftId?'revisao:'+actor.id+':finish-form:'+draftId:null;
 function saveFinish(values:{actual:string;quality:string;qualityReason:string;observations:string}){
  if(draftKey)sessionStorage.setItem(draftKey,JSON.stringify({...values,expires:Date.now()+12*3600000}));
 }
 useEffect(()=>{
  setActual('');setQuality('');setQualityReason('');setObservations('');
  if(!draftKey)return;
  try{
   const saved=JSON.parse(sessionStorage.getItem(draftKey)??'null');
   if(saved&&Date.now()<saved.expires){setActual(saved.actual);setQuality(saved.quality);setQualityReason(saved.qualityReason);setObservations(saved.observations);}
   else if(saved){sessionStorage.removeItem(draftKey);}
  }catch{sessionStorage.removeItem(draftKey);}
 },[draftKey]);
 function act(operation:string,target:string,data:Record<string,unknown>){void task.run(async()=>{
  const args={operation,target,data};const key=await requestKey(actor.id,operation,args);
  await rpc('inspection_action',{...args,request_id:key.id});key.done();
  if(operation==='finish'){
   if(draftKey)sessionStorage.removeItem(draftKey);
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
 <label>Revisadeira<select value={validMachine?machine:''} onChange={e=>{setMachine(e.target.value);setConfirmed(false);localStorage.setItem('revisao-machine',e.target.value);}}><option value="">Selecione</option>{machines?.map(m=><option key={m.id} value={m.id}>{m.code} · {m.name} · {m.busy?'Em uso':'Disponível'}</option>)}</select></label>
 <form className="scan stack" onSubmit={e=>{e.preventDefault();setScan(undefined);setNotice('');void task.run(()=>lookup(code));}}>
 <label>OP / Código de barras<input ref={input} autoFocus required autoComplete="off" value={code} onChange={e=>{setCode(e.target.value);setScan(undefined);}}/></label><button className="primary" disabled={inactive}>{task.busy?'Aguarde…':'Buscar peça'}</button></form>
 <Notice error={task.error||machineError}/>{notice&&<p role="status" className="success">{notice}</p>}
 {resolved&&<div className="success stack"><p role="status">O PCP cadastrou a peça {resolved.barcode}.</p><div className="actions"><button disabled={inactive} onClick={()=>{setCode(resolved.barcode);setSeen(items=>[...items,resolved.id]);void task.run(()=>lookup(resolved.barcode));}}>Consultar peça</button><button onClick={()=>setSeen(items=>[...items,resolved.id])}>Dispensar aviso</button></div></div>}
 {scan&&!scan.found&&<><p className="alert">Peça não cadastrada. Solicite ao PCP o cadastro da peça.</p><button disabled={inactive||!validMachine} onClick={()=>void task.run(async()=>{
  const args={code:code.trim(),machine};const key=await requestKey(actor.id,'pcp',args);const result=await rpc<{found:boolean}>('request_piece_registration',{...args,request_id:key.id});key.done();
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
  const threshold=settings?.variance_percent??10;
  if(p.metragem_prevista>0&&difference/p.metragem_prevista*100>threshold&&!window.confirm('A diferença supera '+threshold+'%. Confirma a metragem?'))return;
  act('finish',i.id,{actual_meters:actualNumber,quality:quality==='yes',quality_reason:qualityReason,observations});
 }}><h2>Finalizar revisão</h2>
 <label>Metros revisados<input inputMode="decimal" required value={actual} onChange={e=>{setActual(e.target.value);saveFinish({actual:e.target.value,quality,qualityReason,observations});}} aria-invalid={!!actual&&(actualNumber===null||actualNumber<=0)}/></label>
 {actualNumber!==null&&<small>Diferença de {meters(Math.abs(actualNumber-p.metragem_prevista))}</small>}
 <label>Segunda qualidade?<select required value={quality} onChange={e=>{setQuality(e.target.value);setQualityReason('');saveFinish({actual,quality:e.target.value,qualityReason:'',observations});}}><option value="">Selecione</option><option value="no">Não</option><option value="yes">Sim</option></select></label>
 {quality==='yes'&&<label>Motivo da segunda qualidade<input required value={qualityReason} onChange={e=>{setQualityReason(e.target.value);saveFinish({actual,quality,qualityReason:e.target.value,observations});}}/></label>}
 <label>Observações<textarea value={observations} onChange={e=>{setObservations(e.target.value);saveFinish({actual,quality,qualityReason,observations:e.target.value});}}/></label>
 <button className="primary" disabled={inactive||!actualNumber||!quality}>Finalizar</button></form></>}
 {actor.role==='admin'&&i&&<form className="stack" onSubmit={e=>{
  e.preventDefault();if(!adminReason.trim())return;
  if(scan.status==='completed')act('authorize',p.id,{reason:adminReason.trim()});
  else if(window.confirm('Confirma o cancelamento da revisão em aberto?'))act('cancel',i.id,{reason:adminReason.trim()});
 }}><label>Justificativa administrativa<input value={adminReason} onChange={e=>setAdminReason(e.target.value)} required/></label>
 <button disabled={inactive}>{scan.status==='completed'?'Autorizar reinspeção':'Cancelar revisão'}</button></form>}
 </Panel>}</div>;
}
interface Card {codigo_barras:string;descricao_completa:string;cliente:string;pedido:string;artigo:string;metragem_prevista:number;actual_meters:number|null;machine:string|null;reviewer:string|null;pause_reason:string|null;numero_op:string|null;tear:string;cor:string;situacao_microdata:string;item:string;numero_peca:string;started_at:string|null;finished_at:string|null;is_second_quality:boolean|null;elapsed_seconds:number|null;age_warning:boolean}
const boardDimensions:Record<string,string>={tear:'Tear',artigo:'Artigo',cor:'Cor',cliente:'Cliente',pedido:'Pedido',numero_op:'OP oficial',item:'Item',numero_peca:'Nº peça',ligamento_tear:'Ligamento',situacao_microdata:'SIT.',revisor:'Revisor final',revisadeira:'Revisadeira',motivo:'Motivo de pausa'};
const filterLabels:Record<string,string>={...boardDimensions,own:'Minhas revisões',status:'Estados',quality:'Qualidade'};
function FilterChoices({scope}:{scope:'board'|'history'}){
 const [dimension,setDimension]=useState('');const [search,setSearch]=useState('');const [term,setTerm]=useState('');
 const [selected,setSelected]=useState<Record<string,string[]>>({});
 useEffect(()=>{const timer=setTimeout(()=>setTerm(search.trim()),250);return()=>clearTimeout(timer);},[search]);
 const {data,error}=useRead('filter-options',()=>dimension?rpc<{value:string}[]>('filter_choices',{scope,dimension,search:term}):Promise.resolve([]),[scope,dimension,term]);
 function toggle(key:string,value:string){setSelected(previous=>{
  const values=previous[key]??[];
  return {...previous,[key]:values.includes(value)?values.filter(item=>item!==value):[...values,value]};
 });}
 return <div className="stack"><label>Campo<select value={dimension} onChange={e=>{setDimension(e.target.value);setSearch('');setTerm('');}}><option value="">Selecione</option>{Object.entries(boardDimensions).map(([key,label])=><option value={key} key={key}>{label}</option>)}</select></label>
 {dimension&&<><label>Buscar opções<input value={search} maxLength={100} onChange={e=>setSearch(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')e.preventDefault();}}/></label><Notice error={error}/>
 {!data&&!error&&<small>Carregando opções…</small>}{data?.length===0&&<small>Nenhuma opção encontrada.</small>}
 <div className="tags" aria-label="Opções de filtro">{data?.map(({value})=><button type="button" key={value} aria-pressed={selected[dimension]?.includes(value)??false} onClick={()=>toggle(dimension,value)}>{value}</button>)}</div></>}
 <div className="tags">{Object.entries(selected).flatMap(([key,values])=>values.map(value=><span key={key+'-'+value}><input type="hidden" name={key} value={value}/><button type="button" onClick={()=>toggle(key,value)} aria-label={'Remover '+boardDimensions[key]+' '+value}>{boardDimensions[key]} · {value} ×</button></span>))}</div></div>;
}
function Board({open,refresh}:{open:boolean;refresh:number}){
 const [search,setSearch]=useState('');const [filter,setFilter]=useState('');const [days,setDays]=useState(30);
 const [criteria,setCriteria]=useState<Record<string,string[]|boolean|string>>({});
 const [formVersion,setFormVersion]=useState(0);
 const {data:settings}=useRead('settings',appSettings,[refresh]);
 useEffect(()=>{if(settings?.concluded_days)setDays(settings.concluded_days);},[settings?.concluded_days]);
 return <><form className="toolbar" key={formVersion} onSubmit={e=>{
  e.preventDefault();const input=new FormData(e.currentTarget), data:Record<string,string[]|boolean|string>={};
  for(const key of Object.keys(boardDimensions)){const values=input.getAll(key).map(String);if(values.length)data[key]=values;}
  if(input.has('quality'))data.quality=input.getAll('quality').map(String);if(input.get('own'))data.own=true;
  if(input.has('status'))data.status=input.getAll('status').map(String);
  setCriteria(data);setFilter(search.trim());
 }}><label>Buscar peça<input value={search} maxLength={120} onChange={e=>setSearch(e.target.value)} placeholder="Código, artigo, cliente ou pedido"/></label>
 {!open&&<label>Concluídas nos últimos dias<input type="number" min="1" max="366" required value={days} onChange={e=>setDays(+e.target.value)}/></label>}
 {open&&<label><input type="checkbox" name="own"/> Minhas revisões</label>}
 <details><summary>Mais filtros</summary><div className="form-grid"><FilterChoices scope="board"/>
 <FilterChecks name="quality" legend="Qualidade" options={{false:'Primeira',true:'Segunda'}}/>
 <FilterChecks name="status" legend="Estados" options={Object.fromEntries(Object.entries(states).filter(([key])=>open?['running','paused'].includes(key):key!=='cancelled'))}/></div></details>
 <button className="primary">Aplicar</button><button type="button" onClick={()=>{setSearch('');setFilter('');setDays(settings?.concluded_days??30);setCriteria({});setFormVersion(n=>n+1);}}>Limpar filtros</button>
 {!!Object.keys(criteria).length&&<div className="tags">{Object.entries(criteria).map(([key,value])=><span className="tag" key={key}>{filterLabels[key]}{Array.isArray(value)?' · '+value.map(item=>key==='status'?states[item]:key==='quality'?item==='true'?'Segunda':'Primeira':item).join(', '):''}</span>)}</div>}</form>
 <div className="board">{(open?['running','paused']:['waiting','running','paused','completed']).filter(state=>!Array.isArray(criteria.status)||criteria.status.includes(state)).map(state=><Column key={state+filter+days+JSON.stringify(criteria)} state={state} search={filter} days={days} filters={criteria} revision={refresh}/>)}</div></>;
}
function FilterChecks({name,legend,options}:{name:string;legend:string;options:Record<string,string>}){
 return <fieldset><legend>{legend}</legend>{Object.entries(options).map(([value,label])=><label key={value}><input type="checkbox" name={name} value={value}/>{label}</label>)}</fieldset>;
}
function Column({state,search,days,filters,revision}:{state:string;search:string;days:number;filters:Record<string,unknown>;revision:number}){
 const [page,setPage]=useState(0);
 const [cursors,setCursors]=useState<string[]>([]);
 const {data,error}=useRead('board-page',()=>rpc<{rows:Card[];count:number;meters:number;next_cursor:string|null}>('board_page',{state,search,days,filters,cursor_code:cursors[page-1]??null}),[state,search,days,page,revision,filters,cursors]);
 return <section className="column"><header className="column-head"><div><h2>{states[state]}</h2><span className="count">{data?.count??'—'}</span></div><div>{state==='completed'?'Realizado':'Previsto'} <strong>{meters(data?.meters)}</strong></div></header>
 <div className="column-body"><Notice error={error}/>{!data&&!error&&<small>Carregando…</small>}
 {data?.rows.length===0&&<p className="empty">Nenhuma peça.</p>}
 {data?.rows.map(card=><article className="card" key={card.codigo_barras}><a href={'#/terminal?codigo='+encodeURIComponent(card.codigo_barras)}>{card.codigo_barras}</a><strong>{card.descricao_completa}</strong>
 <span>{[card.cliente,card.pedido,card.numero_op].filter(Boolean).join(' · ')}</span><small>{[card.machine,card.reviewer,card.pause_reason].filter(Boolean).join(' · ')}</small>
 <small>Tear {card.tear} · Cor {card.cor} · SIT. {card.situacao_microdata} · Item {card.item} / Peça {card.numero_peca}</small>
 {card.started_at&&<small>Início {dateTime(card.started_at)}{card.finished_at?' · Fim '+dateTime(card.finished_at):''}{card.elapsed_seconds!=null?' · '+Math.round(card.elapsed_seconds/60)+' min':''}</small>}
 {card.is_second_quality!==null&&<span className={'tag '+(card.is_second_quality?'late':'ontime')}>{card.is_second_quality?'Segunda qualidade':'Primeira qualidade'}</span>}
 {card.age_warning&&<span className="tag near">Acima do tempo de alerta</span>}
 <div className="card-foot">{card.artigo}<strong>{meters(card.actual_meters??card.metragem_prevista)}</strong></div></article>)}</div>
 <div className="pager"><button disabled={page===0} onClick={()=>setPage(page-1)}>Anterior</button><button disabled={!data?.next_cursor||(page+1)*25>=data.count} onClick={()=>{if(data?.next_cursor){setCursors(previous=>[...previous.slice(0,page),data.next_cursor!]);setPage(page+1);}}}>Próxima</button></div></section>;
}

interface Summary {pieces:number;meters:number;expected:number;second_pieces:number;second_meters:number;net_hours:number;productivity:number|null;trend:{day:string;pieces:number;meters:number;second_meters:number|null}[];pauses:{reason:string;seconds:number}[]}
const isoDay=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo'}).format(new Date());
function Dashboard({route,admin}:{route:string;admin:boolean}){
 const today=isoDay();const [first,setFirst]=useState(today);const [last,setLast]=useState(today);
 const [range,setRange]=useState([today,today]);
 const [dimension,setDimension]=useState(route==='qualidade'?'qualidade':'dia');
 const [showInventory,setShowInventory]=useState(false);
 const {data,error}=useRead('dashboard',()=>rpc<Summary>('dashboard_summary',{first_day:range[0],last_day:range[1]}),range);
 const {data:breakdown,error:breakdownError}=useRead('dashboard-breakdown',()=>rpc<{activity_hours:number;rows:{label:string;pieces:number;meters:number;expected:number;second_meters:number}[]}>('dashboard_breakdown',{first_day:range[0],last_day:range[1],dimension}),[...range,dimension]);
 function preset(value:string){
  const now=new Date(today+'T00:00:00Z');
  const begin=new Date(now);const end=new Date(now);
  if(value==='Ontem'){begin.setUTCDate(begin.getUTCDate()-1);end.setUTCDate(end.getUTCDate()-1);}
  if(value==='Semana'){begin.setUTCDate(begin.getUTCDate()-(begin.getUTCDay()+6)%7);end.setTime(begin.getTime()+6*86400000);}
  if(value==='Mês'){begin.setUTCDate(1);end.setUTCMonth(end.getUTCMonth()+1,0);}
  const start=begin.toISOString().slice(0,10), finish=end.toISOString().slice(0,10);
  setFirst(start);setLast(finish);setRange([start,finish]);
 }
 const num=(value:number|null|undefined)=>value==null?'—':Number(value).toLocaleString('pt-BR',{maximumFractionDigits:2});
 const share=(value:number,total:number)=>total?num(value*100/total)+'%':'—';
 const exportTask=useTask();
 function exportExcel(){void exportTask.run(async()=>{
  if(!data)return;
  await saveWorkbook('ecosimple-revisao.xlsx',[
   {name:'Resumo',rows:[['ECOSIMPLE Revisão','Relatório de produção'],['De',range[0]],['Até',range[1]],['Gerado em',dateTime(new Date().toISOString())],['Peças',data.pieces],['Metros realizados',data.meters],['Metros de segunda',data.second_meters]]},
   {name:'Produção',rows:[['Data','Peças','Metros','Metros segunda'],...data.trend.map(row=>[row.day,row.pieces,row.meters,row.second_meters??0])]},
   {name:'Agrupamento',rows:[[dimension,'Peças','Realizado','Previsto','Segunda'],...(breakdown?.rows??[]).map(row=>[row.label,row.pieces,row.meters,row.expected,row.second_meters])]},
   {name:'Paradas',rows:[['Motivo','Horas de espera'],...data.pauses.map(row=>[row.reason,row.seconds/3600])]},
  ]);
 });}
 return <><form className="toolbar" onSubmit={e=>{e.preventDefault();setRange([first,last]);}}><label>Data inicial<input type="date" value={first} required onChange={e=>setFirst(e.target.value)}/></label><label>Data final<input type="date" value={last} min={first} required onChange={e=>setLast(e.target.value)}/></label><button className="primary">Aplicar período</button>{['Hoje','Ontem','Semana','Mês'].map(value=><button type="button" key={value} onClick={()=>preset(value)}>{value}</button>)}</form>
 <Notice error={error||breakdownError||exportTask.error}/>{!data&&!error&&<p>Carregando indicadores…</p>}{data&&<>
 <header className="print-report"><img src={logo} alt="Ecosimple"/><h2>Relatório de revisão</h2><p>Período {range.map(day=>day.split('-').reverse().join('/')).join(' a ')} · Gerado em {dateTime(new Date().toISOString())}</p></header>
 <div className="metrics">{(route==='qualidade'?[
  ['Peças de primeira',num(data.pieces-data.second_pieces)],['Peças de segunda',num(data.second_pieces)],['% peças de segunda',share(data.second_pieces,data.pieces)],['% metros de segunda',share(data.second_meters,data.meters)]
 ]:route==='paradas'?[['Horas de espera das peças',num(data.pauses.reduce((sum,x)=>sum+x.seconds/3600,0))]]:[
  ['Peças concluídas',num(data.pieces)],['Metros revisados',meters(data.meters)],['Metros previstos',meters(data.expected)],['Horas líquidas do grupo concluído',num(data.net_hours)],['Produtividade (m/h)',num(data.productivity)]
 ]).map(([label,value])=><article key={label} className="panel padded"><small>{label}</small><strong>{value}</strong></article>)}</div>
 <Panel>{route==='paradas'?<><h2>Espera por motivo</h2>{!!data.pauses.length&&<Suspense fallback={<p>Carregando gráfico…</p>}><PauseChart rows={data.pauses}/></Suspense>}{data.pauses.map(p=><p key={p.reason}>{p.reason} · {num(p.seconds/3600)} h</p>)}{!data.pauses.length&&<p>Sem dados para o período.</p>}</>:<>
 <h2>Conclusões por dia</h2>{!!data.trend.length&&<Suspense fallback={<p>Carregando gráfico…</p>}><ProductionChart rows={data.trend}/></Suspense>}{data.trend.map(row=><div key={row.day} className="metric-row"><span>{row.day.split('-').reverse().join('/')}</span><span>{row.pieces} peças</span><span>{meters(row.meters)}</span><span>Segunda · {meters(row.second_meters??0)}</span></div>)}{!data.trend.length&&<p>Sem dados para o período.</p>}</>}
 {route==='relatorios'&&admin&&<div className="actions"><button disabled={exportTask.busy} onClick={exportExcel}>Exportar Excel</button><button onClick={()=>window.print()}>Imprimir relatório / PDF</button></div>}</Panel>
 {route!=='paradas'&&<Panel><label>Agrupar conclusões por<select value={dimension} onChange={e=>setDimension(e.target.value)}>{Object.entries({dia:'Dia',semana:'Semana',mes:'Mês',tear:'Tear',artigo:'Artigo',cor:'Cor',cliente:'Cliente',pedido:'Pedido',revisor:'Revisor final',revisadeira:'Revisadeira final',qualidade:'Motivo de segunda qualidade'}).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
 {breakdown&&<><p>Horas registradas dentro do período · {num(breakdown.activity_hours)} h</p>
 <div className="table-scroll"><table><thead><tr><th>Grupo</th><th>Peças</th><th>Realizado</th><th>Previsto</th><th>Segunda</th></tr></thead><tbody>{breakdown.rows.map(row=><tr key={row.label}><td>{row.label}</td><td>{row.pieces}</td><td>{meters(row.meters)}</td><td>{meters(row.expected)}</td><td>{meters(row.second_meters)}</td></tr>)}</tbody></table></div>{!breakdown.rows.length&&<p>Sem dados para o período.</p>}</>}</Panel>}</>}
 {route==='producao'&&<Panel><button aria-expanded={showInventory} onClick={()=>setShowInventory(open=>!open)}>Inventário em aberto e envelhecimento</button>{showInventory&&<InventoryAging/>}</Panel>}</>;
}
function InventoryAging(){
 const [dimension,setDimension]=useState('tear');
 const {data,error}=useRead('inventory-aging',()=>rpc<{pieces:number;zero_expected:number;groups:number;rows:{label:string;state:string;pieces:number;meters:number;zero_expected:number;average_hours:number;oldest_hours:number;age_alerts:number}[]}>('inventory_aging',{dimension}),[dimension]);
 return <><p>Posição atual do estoque em aberto.</p><label>Agrupar inventário por<select value={dimension} onChange={e=>setDimension(e.target.value)}>{['tear','artigo','cor','cliente','pedido','revisor','revisadeira'].map(key=><option value={key} key={key}>{boardDimensions[key]}</option>)}</select></label>
 <Notice error={error}/>{!data&&!error&&<p>Carregando inventário…</p>}{data&&<><p>{data.pieces} peças · {data.zero_expected} com previsão zero</p>{data.groups>data.rows.length&&<p>Exibindo os 100 maiores grupos.</p>}
 <div className="table-scroll"><table><thead><tr><th>Grupo</th><th>Estado</th><th>Peças</th><th>Previsto</th><th>Previsão zero</th><th>Idade média (h)</th><th>Maior idade (h)</th><th>Acima do alerta</th></tr></thead><tbody>{data.rows.map(row=><tr key={row.label+'-'+row.state}><td>{row.label}</td><td>{states[row.state]}</td><td>{row.pieces}</td><td>{meters(row.meters)}</td><td>{row.zero_expected}</td><td>{row.average_hours.toLocaleString('pt-BR')}</td><td>{row.oldest_hours.toLocaleString('pt-BR')}</td><td>{row.age_alerts}</td></tr>)}</tbody></table></div></>}</>;
}

type Parsed=Awaited<ReturnType<typeof import('./pdf').readMicrodata>>;
type ImportRow=Parsed['pieces'][number];
const editableFields={codigo_barras:'Código de barras',tear:'Tear',artigo:'Artigo',situacao_microdata:'SIT.',cor:'Cor',batidas:'Batidas',descricao_artigo:'Descrição do artigo',descricao_cor:'Complemento de cor',metragem_prevista:'Metragem prevista',rolo_urdume:'Rolo urdume',item:'Item',numero_peca:'Peça',ligamento_tear:'Ligamento',pedido:'Pedido',cliente:'Cliente'} as const;
type EditableField=keyof typeof editableFields;
function Importer({actor}:{actor:Profile}){
 const task=useTask();const [files,setFiles]=useState<Parsed[]>([]);const [progress,setProgress]=useState('');const [result,setResult]=useState<Record<string,number>>();
 const [batch,setBatch]=useState<string>();const [search,setSearch]=useState('');const [page,setPage]=useState(0);
 const [edit,setEdit]=useState<{fi:number;pi:number;row:ImportRow}>();
 const [recovered,setRecovered]=useState<string>();const [pendingVersion,setPendingVersion]=useState(0);
 const [reviewed,setReviewed]=useState<string>();
 const [showOrphans,setShowOrphans]=useState(false);
 const [pdfLoadFailed,setPdfLoadFailed]=useState(false);
 const {data:pendingImports,error:pendingError}=useRead('ready-imports',()=>rpc<{id:string;created_at:string;files:number}[]>('ready_imports',{}),[pendingVersion,batch,result]);
 const {data:reviewable,error:reviewableError}=useRead('reviewable-imports',()=>rpc<{id:string;committed_at:string;conflicts:number}[]>('reviewable_imports',{}),[pendingVersion,result]);
 const draft=useRef<{id:string;uploaded:Set<string>}>(null);
 const controller=useRef<AbortController>(null);
 function read(incoming:FileList){
  const chosen=Array.from(incoming);
  if(!chosen.length)return;
  void task.run(async()=>{
  if(chosen.length>limits.files)throw new Error('Selecione até 10 arquivos.');
  setPdfLoadFailed(false);
  const reader=await import('./pdf').catch(()=>null);
  if(!reader){setPdfLoadFailed(true);return;}
  const abort=new AbortController();controller.current=abort;
  try{
   const parsed:Parsed[]=[];
   for(const file of chosen) parsed.push(await reader.readMicrodata(file,(p,t)=>setProgress(file.name+' · '+p+'/'+t),abort.signal));
   setResult(undefined);setBatch(undefined);setPage(0);setEdit(undefined);draft.current=null;
   setFiles(parsed.filter((value,index)=>parsed.findIndex(p=>p.sha256===value.sha256)===index));
  }finally{controller.current=null;setProgress('');}
 });}
 const selected=files.flatMap(f=>f.pieces).filter(p=>p.selected);
 const codes=[...new Set(files.flatMap(f=>f.pieces).map(p=>p.normalized.codigo_barras).filter(Boolean))];
 const {data:comparison,error:comparisonError}=useRead('compare-import',()=>codes.length>0?rpc<{codigo_barras:string;snapshot:Record<string,unknown>}[]>('compare_import_codes',{codes}):Promise.resolve([]),[codes.join('|')]);
 const existing=new Map(comparison?.map(row=>[row.codigo_barras,row.snapshot]));
 const rows=files.flatMap((f,fi)=>f.pieces.map((p,pi)=>({p,fi,pi}))).filter(({p})=>JSON.stringify(p.normalized).toLowerCase().includes(search.toLowerCase()));
 function editRow(form:HTMLFormElement){
  if(!edit)return;
  const source=new FormData(form);
  const normalized={...edit.row.normalized};
  const issues:ImportRow['issues']=[];
  for(const key of Object.keys(editableFields) as EditableField[]){
   const value=String(source.get(key)??'').trim();
   if(key==='batidas'||key==='metragem_prevista'){
    normalized[key]=decimal(value);
    if(normalized[key]===null)issues.push({field:key,severity:'error',message:'Decimal inválido.'});
   }else if(key==='rolo_urdume'){normalized[key]=value||null;}
   else{normalized[key]=value;if(!value&&!['descricao_cor','pedido','cliente'].includes(key))issues.push({field:key,severity:'error',message:'Campo obrigatório.'});}
  }
  if(!/^\d{15}$/.test(normalized.codigo_barras))issues.push({field:'codigo_barras',severity:'error',message:'Confirme um código de 15 dígitos.'});
  if(normalized.metragem_prevista===0)issues.push({field:'metragem_prevista',severity:'warning',message:'Metragem prevista igual a zero.'});
  if(!normalized.codigo_barras.endsWith(normalized.item.padStart(3,'0')+normalized.numero_peca.padStart(3,'0')))issues.push({field:'codigo_barras',severity:'warning',message:'Sufixo difere do item e da peça.'});
  normalized.descricao_completa=[normalized.descricao_artigo,normalized.descricao_cor].filter(Boolean).join(' ');
  const correctionReason=String(source.get('correctionReason')??'').trim();
  setFiles(old=>old.map((f,fi)=>fi!==edit.fi?f:{...f,pieces:f.pieces.map((row,pi)=>pi!==edit.pi?row:{...row,normalized,issues,correctionReason,selected:!issues.some(issue=>issue.severity==='error')})}));
  setEdit(undefined);
 }
 function commit(){void task.run(async()=>{
  let id=batch;
  if(!id){
   const pending=draft.current??{id:crypto.randomUUID(),uploaded:new Set<string>()};
   draft.current=pending;id=pending.id;
   for(const f of files){
    if(!pending.uploaded.has(f.sha256)){
     const {error}=await db.storage.from('microdata-pdfs').upload(id+'/'+f.sha256+'.pdf',f.file,{contentType:'application/pdf'});
     if(error&&error.statusCode!=='409')throw error;
     pending.uploaded.add(f.sha256);
    }
    const verified=await db.functions.invoke('verify-import',{body:{batch:id,sha256:f.sha256}});
    if(verified.error)throw new Error('O servidor não conseguiu validar o PDF original: '+f.name);
   }
   await rpc('stage_import',{batch:id,files:files.map(f=>({name:f.name,sha256:f.sha256,page_count:f.page_count,pieces:f.pieces.map(({normalized,selected,correctionReason})=>({normalized,selected,correctionReason}))}))});setBatch(id);
  }
  const key=await requestKey(actor.id,'import',id);
  setResult(await rpc('commit_import',{batch:id,request_id:key.id}));key.done();
 });}
 return <><Panel><label className="upload" onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();read(e.dataTransfer.files);}}><FileUp size={32}/> Solte os PDFs do Microdata ou selecione arquivos<input type="file" multiple accept="application/pdf,.pdf" disabled={task.busy} onChange={e=>{if(e.target.files)read(e.target.files);e.target.value='';}}/></label>
 <Notice error={task.error||comparisonError||pendingError||reviewableError}/>
 {pdfLoadFailed&&<><Notice error="Não foi possível carregar o leitor de PDFs. Atualize a página e selecione o arquivo novamente."/>
 <button type="button" onClick={()=>window.location.reload()}>Atualizar página</button></>}
 {progress&&<p role="status">{progress}</p>}{progress&&<button onClick={()=>controller.current?.abort()}>Cancelar leitura</button>}</Panel>
 <Panel><ImportOrigins/></Panel>
 <Panel><button onClick={()=>setShowOrphans(open=>!open)}>{showOrphans?'Fechar limpeza':'Conferir PDFs órfãos'}</button>{showOrphans&&<OrphanPdfs/>}</Panel>
 {!!pendingImports?.some(p=>p.id!==batch)&&<Panel><h2>Lotes aguardando confirmação</h2>{pendingImports.filter(p=>p.id!==batch).map(p=><button key={p.id} onClick={()=>setRecovered(p.id)}>{dateTime(p.created_at)} · {p.files} arquivo(s)</button>)}</Panel>}
 {recovered&&<RecoveredBatch key={recovered} batch={recovered} actor={actor} done={()=>setPendingVersion(n=>n+1)} close={()=>setRecovered(undefined)}/>}
 {!!reviewable?.length&&<Panel><h2>Divergências pendentes</h2>{reviewable.map(p=><button key={p.id} onClick={()=>setReviewed(p.id)}>{dateTime(p.committed_at)} · {p.conflicts} divergência(s)</button>)}</Panel>}
 {reviewed&&<ConflictReview key={reviewed} batch={reviewed} actor={actor} done={()=>setPendingVersion(n=>n+1)} close={()=>setReviewed(undefined)}/>}
 {files.length>0&&<Panel><h2>Prévia do lote</h2><p>{selected.length} fichas selecionadas · {meters(selected.reduce((sum,p)=>sum+(p.normalized.metragem_prevista??0),0))}</p>
 <label>Filtrar fichas<input value={search} onChange={e=>{setSearch(e.target.value);setPage(0);}}/></label>
 <div className="table-scroll"><table><thead><tr><th>Incluir</th><th>Código</th><th>Descrição</th><th>Metros</th><th>Validação</th></tr></thead><tbody>
 {rows.slice(page*20,page*20+20).map(({p,fi,pi})=><tr key={fi+'-'+pi}><td><input type="checkbox" aria-label={'Incluir '+p.normalized.codigo_barras} checked={p.selected} disabled={!!batch||task.busy||p.issues.some(i=>i.severity==='error')} onChange={e=>{const checked=e.target.checked;setFiles(old=>old.map((f,i)=>i!==fi?f:{...f,pieces:f.pieces.map((row,j)=>j!==pi?row:{...row,selected:checked})}));}}/></td>
 <td>{p.normalized.codigo_barras}</td><td>{p.normalized.descricao_completa}</td><td>{meters(p.normalized.metragem_prevista)}</td><td>{p.issues.map(i=>i.message).join(' ')||'Válida'} {existing.has(p.normalized.codigo_barras)&&<span className="tag">Já cadastrada</span>} <button disabled={task.busy||!!batch} onClick={()=>setEdit({fi,pi,row:p})}>Conferir ficha</button></td></tr>)}
 </tbody></table></div>
 <div className="pager"><button disabled={!page} onClick={()=>setPage(page-1)}>Anterior</button><button disabled={(page+1)*20>=rows.length} onClick={()=>setPage(page+1)}>Próxima</button></div>
 <button className="primary" disabled={task.busy||!!result||!selected.length||!navigator.onLine} onClick={commit}>{task.busy?'Processando…':'Confirmar importação'}</button>
 {result&&<p className="success">{result.novas} novas · {result.iguais} iguais · {result.conflitos} conflitos · {result.omitidas} omitidas · {meters(result.metros_novos)}</p>}</Panel>}
 {edit&&<Panel><h2>Conferir ficha de origem</h2><form className="form-grid" onSubmit={e=>{e.preventDefault();editRow(e.currentTarget);}}>{(Object.entries(editableFields) as [EditableField,string][]).map(([key,label])=>{
  const current=existing.get(edit.row.normalized.codigo_barras)?.[key];const value=edit.row.normalized[key];
  return <label key={key}>{label}<input name={key} readOnly={key==='codigo_barras'&&/^\d{15}$/.test(String(value))} defaultValue={typeof value==='number'?String(value).replace('.',','):value??''}/>{current!==undefined&&current!==value&&<small>Cadastrado · {String(current??'—')}</small>}</label>;
 })}<label>Justificativa da correção<input name="correctionReason" required maxLength={500} defaultValue={edit.row.correctionReason}/></label><div className="actions"><button type="button" onClick={()=>setEdit(undefined)}>Voltar</button><button className="primary">Atualizar prévia</button></div></form></Panel>}</>;
}
function ImportOrigins(){
 const [open,setOpen]=useState(false);
 const [offset,setOffset]=useState(0);
 const {data,error}=useRead('import-origins',()=>open?rpc<{
  id:string;source_system:'kanban'|'manual';file_name:string|null;created_at:string;status:string;
  result?:{counts?:Record<string,number>;items?:{source_order_id:string;codigo_barras:string;outcome:string;reason?:string}[]};
 }[]>('review_import_origins',{p_offset:offset}):Promise.resolve([]),[open,offset]);
 const statuses:Record<string,string>={received:'Recebido',committed:'Concluído',conflict:'Com pendências',ready:'Pronto para confirmar',
  draft:'Rascunho',validating:'Validando',failed:'Falha',cancelled:'Cancelado'};
 return <section className="stack"><button aria-expanded={open} onClick={()=>setOpen(value=>!value)}>Histórico e origem das importações</button>
 {open&&<><Notice error={error}/>{data?.length===0&&<p>Nenhum lote nesta página.</p>}
 {data?.map(row=><details key={row.id}><summary>{row.source_system==='kanban'?'Kanban':'Importação manual'} · {row.file_name??'Sem arquivo'} · {statuses[row.status]??row.status}</summary>
 <p>{dateTime(row.created_at)} · {row.id}</p>
 {row.result?.items?.filter(item=>['pending','conflict'].includes(item.outcome)).map(item=><div key={item.source_order_id}>{item.codigo_barras} · {item.reason??'Conflito cadastral'}</div>)}
 </details>)}<div className="actions"><button disabled={offset===0} onClick={()=>setOffset(value=>Math.max(0,value-30))}>Anterior</button>
 <button disabled={data?.length!==30} onClick={()=>setOffset(value=>value+30)}>Próxima</button></div></>}
 </section>;
}
function OrphanPdfs(){
 const task=useTask();const [version,setVersion]=useState(0);const [confirmation,setConfirmation]=useState('');
 const {data,error}=useRead('orphan-pdfs',()=>rpc<{path:string;created_at:string;pending:boolean}[]>('list_orphan_pdfs',{}),[version]);
 return <section className="stack"><h2>Limpeza de PDFs órfãos</h2><p>Arquivos sem vínculo com a ficha de um lote, enviados há pelo menos sete dias.</p>
 <Notice error={error||task.error}/>{data?.length===0&&<p>Nenhum PDF elegível.</p>}
 {data?.map(row=><div key={row.path} className="stack"><code style={{overflowWrap:'anywhere'}}>{row.path}</code><small>{dateTime(row.created_at)}{row.pending?' · Remoção pendente':''}</small>
 {confirmation!==row.path?<button onClick={()=>setConfirmation(row.path)}>Selecionar para remoção</button>:<div className="actions"><button onClick={()=>setConfirmation('')}>Voltar</button><button disabled={task.busy} onClick={()=>void task.run(async()=>{
  try{const {error}=await db.functions.invoke('verify-import',{body:{orphan:row.path}});if(error)throw error;setConfirmation('');}finally{setVersion(n=>n+1);}
 })}>Confirmar exclusão definitiva</button></div>}</div>)}</section>;
}
const fields:Record<string,{table:string;order?:string;columns:Record<string,string>}>={
 historico:{table:'inspections',columns:{barcode:'Código',status:'Estado',started_at:'Início',finished_at:'Fim',machine:'Revisadeira',reviewer:'Revisor final',expected_meters:'Previsto',actual_meters:'Realizado',is_second_quality:'Segunda qualidade',work_seconds:'Tempo líquido',pause_seconds:'Pausa'}},
 pecas:{table:'fabric_pieces',columns:{codigo_barras:'Código',descricao_completa:'Descrição',tear:'Tear',cliente:'Cliente',pedido:'Pedido',metragem_prevista:'Previsto'}},
 pcp:{table:'pcp_requests',columns:{barcode:'Código',status:'Estado',occurrences:'Ocorrências',created_at:'Recebida'}},
 usuarios:{table:'profiles',columns:{login:'Login',full_name:'Nome',role:'Perfil',active:'Ativo',must_change_password:'Troca de senha'}},
 revisadeiras:{table:'machines',columns:{code:'Código',name:'Nome',description:'Descrição',location:'Local',active:'Ativa'}},
 motivos:{table:'pause_reasons',columns:{code:'Código',name:'Motivo',requires_details:'Detalhes obrigatórios',active:'Ativo'}},
 auditoria:{table:'audit_logs',columns:{created_at:'Data',action:'Ação',entity_type:'Objeto',entity_id:'ID',reason:'Justificativa'}},
 configuracoes:{table:'app_settings',order:'key',columns:{key:'Configuração',value:'Valor'}},
};
function Records({route,actor}:{route:string;actor:Profile}){
 const f=fields[route];const kind=({pecas:'piece',pcp:'pcp',revisadeiras:'machine',motivos:'reason'} as Record<string,string>)[route];
 const [menu,setMenu]=useState<{id:string;label:string}>();const [explanation,setExplanation]=useState('');
 const [setting,setSetting]=useState<{key:string;value:number}>();
 const [userEdit,setUserEdit]=useState<Record<string,unknown>>();
 const [page,setPage]=useState(0);const [version,setVersion]=useState(0);const task=useTask();
 const [correction,setCorrection]=useState<Record<string,unknown>>();
 const [reference,setReference]=useState<Record<string,unknown>>();
 const today=isoDay();
 const initial=new Date(today+'T00:00:00Z');initial.setUTCDate(initial.getUTCDate()-29);
 const [history,setHistory]=useState({first_day:initial.toISOString().slice(0,10),last_day:today,search:'',filters:{}});
 const [historyForm,setHistoryForm]=useState(0);
 const [cursors,setCursors]=useState<{after_date:unknown;after_id:unknown}[]>([]);
 const {data,error}=useRead<Record<string,unknown>[]>('records',async()=>{
  if(route==='historico'){
   const records=await rpc<Record<string,unknown>[]>('get_history',{...history,...cursors[page-1]});
   return records.map(record=>({...record,barcode:(record.piece_snapshot as {codigo_barras?:string}).codigo_barras}));
  }
  return list<Record<string,unknown>>(f.table,Object.keys(f.columns).join(',')+(f.order?'':',id')+(route==='pecas'?',updated_at,descricao_artigo,descricao_cor,production_orders(numero_op),import_items(import_files(storage_path))':''),page,f.order);
 },[route,page,version,history,cursors]);
 function render(key:string,value:unknown){
  if(value==null)return '—';if(typeof value==='boolean')return value?'Sim':'Não';
  if(key.endsWith('_at')&&typeof value==='string')return dateTime(value);
  if(key.includes('meters')||key==='metragem_prevista')return meters(Number(value));
  if(key.endsWith('_seconds')){const seconds=Number(value);return [Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60].map(unit=>String(unit).padStart(2,'0')).join(':');}
  if(key==='key')return settingNames[String(value)]??String(value);
  return states[String(value)]??String(value);
 }
 return <>{route==='historico'&&<form className="toolbar" key={historyForm} onSubmit={e=>{
  e.preventDefault();const values=new FormData(e.currentTarget);
  const filters:Record<string,unknown>={status:values.getAll('status'),quality:values.getAll('quality')};
  for(const key of Object.keys(boardDimensions)){const selected=values.getAll(key).map(String);if(selected.length)filters[key]=selected;}
  setHistory({first_day:String(values.get('start')),last_day:String(values.get('end')),search:String(values.get('search')).trim(),filters});setCursors([]);setPage(0);
 }}><label>De<input type="date" name="start" required defaultValue={history.first_day}/></label><label>Até<input type="date" name="end" required defaultValue={history.last_day}/></label>
 <label>Buscar<input name="search" maxLength={120} placeholder="Código, artigo, cliente ou pedido"/></label>
 <FilterChecks name="status" legend="Estados" options={Object.fromEntries(Object.entries(states).filter(([value])=>value!=='waiting'))}/>
 <FilterChecks name="quality" legend="Qualidade" options={{false:'Primeira',true:'Segunda'}}/>
 <details><summary>Filtros da ficha</summary><FilterChoices scope="history"/></details>
 <button className="primary">Aplicar filtros</button><button type="button" onClick={()=>{setHistory({first_day:initial.toISOString().slice(0,10),last_day:today,search:'',filters:{}});setCursors([]);setPage(0);setHistoryForm(n=>n+1);}}>Limpar filtros</button></form>}
 <Panel><Notice error={error||task.error}/>{!data&&!error&&<p>Carregando…</p>}
 {data?.length===0&&<p>Nenhum registro.</p>}{!!data?.length&&<div className="table-scroll"><table><thead><tr>{Object.values(f.columns).map(label=><th key={label}>{label}</th>)}{kind&&<th>Ações</th>}</tr></thead>
 <tbody>{data.map(row=><tr key={String(row.id??row.key)}>{Object.keys(f.columns).map(key=><td key={key}>{render(key,row[key])}</td>)}{kind&&<td><button disabled={row.active===false||kind==='pcp'&&row.status!=='pending'||kind==='reason'&&row.code==='OTHER'} onClick={()=>{setExplanation('');setMenu({id:String(row.id),label:String(row.codigo_barras??row.barcode??row.name)});}}>{kind==='pcp'?'Cancelar solicitação':'Arquivar'}</button></td>}{route==='usuarios'&&<td><button onClick={()=>setUserEdit(row)}>Gerenciar</button></td>}{actor.role==='admin'&&(route==='pecas'||route==='historico')&&<td><button onClick={()=>setCorrection(row)}>Revisar registro</button></td>}{actor.role==='admin'&&['machine','reason'].includes(kind)&&<td><button onClick={()=>setReference(row)}>Editar</button></td>}</tr>)}</tbody></table></div>}
 <div className="pager"><button disabled={!page} onClick={()=>setPage(page-1)}>Anterior</button><button disabled={data?.length!==25} onClick={()=>{
  if(route==='historico'&&data?.length){const last=data[data.length-1];setCursors(current=>[...current.slice(0,page),{after_date:last.history_date,after_id:last.id}]);}
  setPage(page+1);
 }}>Próxima</button></div></Panel>
 {menu&&<Panel><h2>{kind==='pcp'?'Cancelar solicitação':'Arquivar registro'} · {menu.label}</h2>
 <form className="stack" onSubmit={e=>{e.preventDefault();void task.run(async()=>{
  const args={kind,target:menu.id,reason:explanation.trim()};const key=await requestKey(actor.id,'archive',args);
  await rpc('archive_record',{...args,request_id:key.id});key.done();setMenu(undefined);setVersion(v=>v+1);
 });}}><label>Justificativa<input required value={explanation} onChange={e=>setExplanation(e.target.value)}/></label>
 <div className="actions"><button type="button" onClick={()=>setMenu(undefined)}>Voltar</button><button className="primary" disabled={task.busy||!explanation.trim()}>Confirmar</button></div></form></Panel>}
 {correction&&<Correction row={correction} piece={route==='pecas'} actor={actor} done={()=>{setCorrection(undefined);setVersion(v=>v+1);}} close={()=>setCorrection(undefined)}/>}
 {reference&&<Panel><h2>Editar {String(reference.code)}</h2><form key={String(reference.id)} className="form-grid" onSubmit={e=>{e.preventDefault();const fields=new FormData(e.currentTarget);void task.run(async()=>{
  const args={kind,target:reference.id,patch:{name:fields.get('name'),active:fields.get('active')==='on',location:fields.get('location'),description:fields.get('description'),requires_details:fields.get('details')==='on'},reason:String(fields.get('reason'))};
  const key=await requestKey(actor.id,'edit_reference',args);await rpc('edit_reference',{...args,request_id:key.id});key.done();setReference(undefined);setVersion(v=>v+1);
 });}}><label>Nome<input name="name" required defaultValue={String(reference.name)}/></label><label><input type="checkbox" name="active" defaultChecked={Boolean(reference.active)}/> Ativo</label>
 {kind==='machine'?<><label>Local<input name="location" defaultValue={String(reference.location??'')}/></label><label>Descrição<input name="description" defaultValue={String(reference.description??'')}/></label></>:<label><input type="checkbox" name="details" defaultChecked={Boolean(reference.requires_details)}/> Exigir detalhes</label>}
 <label>Justificativa<input name="reason" required/></label><button type="button" onClick={()=>setReference(undefined)}>Voltar</button><button className="primary" disabled={task.busy}>Salvar</button></form></Panel>}
 {route==='configuracoes'&&<Panel><h2>Editar configuração</h2><form className="form-grid" key={setting?.key} onSubmit={e=>{e.preventDefault();const values=new FormData(e.currentTarget);if(!setting)return;void task.run(async()=>{
  await rpc('update_setting',{setting:setting.key,amount:Number(values.get('amount')),reason:String(values.get('reason'))});setSetting(undefined);setVersion(v=>v+1);
 });}}><label>Configuração<select value={setting?.key??''} onChange={e=>{const found=data?.find(row=>row.key===e.target.value);setSetting(found?{key:String(found.key),value:Number(found.value)}:undefined);}}><option value="">Selecione</option>{data?.map(row=><option key={String(row.key)} value={String(row.key)}>{settingNames[String(row.key)]}</option>)}</select></label>
 {setting&&<><label>Novo valor<input name="amount" type="number" min={1} required defaultValue={setting.value}/></label><label>Justificativa<input name="reason" required/></label><button className="primary" disabled={task.busy}>Salvar</button></>}</form></Panel>}
 {userEdit&&<Panel><h2>Gerenciar {String(userEdit.login)}</h2><form key={String(userEdit.id)} className="form-grid" onSubmit={e=>{e.preventDefault();const data=new FormData(e.currentTarget);void task.run(async()=>{
  const password=String(data.get('password')??'');
  const body={action:password?'reset':'edit',target:userEdit.id,full_name:data.get('full_name'),role:data.get('role'),active:data.get('active')==='on',reason:data.get('reason'),password:password||undefined};
  const {error}=await db.functions.invoke('users',{body});
  if(error){if('context' in error&&error.context instanceof Response){const detail=await error.context.json();throw new Error(detail.error??error.message);}throw error;}
  setUserEdit(undefined);setVersion(v=>v+1);
 });}}>
 <label>Nome<input name="full_name" required defaultValue={String(userEdit.full_name)}/></label>
 <label>Perfil<select name="role" defaultValue={String(userEdit.role)}><option value="revisor">Revisor</option><option value="admin">Administrador</option></select></label>
 <label><input type="checkbox" name="active" defaultChecked={Boolean(userEdit.active)}/> Ativo</label>
 {userEdit.id!==actor.id&&<label>Nova senha temporária para redefinir<input type="password" name="password" minLength={12} autoComplete="new-password"/></label>}
 <label>Justificativa<input name="reason" required/></label>
 <button type="button" onClick={()=>setUserEdit(undefined)}>Voltar</button><button className="primary" disabled={task.busy}>Salvar</button></form></Panel>}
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
function RecoveredBatch({batch,actor,done,close}:{batch:string;actor:Profile;done:()=>void;close:()=>void}){
 const task=useTask();const [summary,setSummary]=useState<Record<string,number>>();const [reason,setReason]=useState('');const [page,setPage]=useState(0);
 const {data,error}=useRead('batch-preview',async()=>{
  const {data,error}=await db.from('import_items').select('selected,normalized_data,import_files!inner(import_id)').eq('import_files.import_id',batch).order('page_no').order('block_no').limit(1000);
  if(error)throw error;
  return data as unknown as {selected:boolean;normalized_data:ImportRow['normalized']}[];
 },[batch]);
 return <Panel><h2>Lote recuperado</h2><Notice error={error||task.error}/>{data&&<>
 <p>{data.filter(row=>row.selected).length} fichas selecionadas</p>
 <div className="table-scroll"><table><thead><tr><th>Código</th><th>Descrição</th><th>Previsto</th><th>Seleção</th></tr></thead><tbody>{data.slice(page*20,page*20+20).map((row,i)=><tr key={i}><td>{row.normalized_data.codigo_barras}</td><td>{row.normalized_data.descricao_completa}</td><td>{meters(row.normalized_data.metragem_prevista)}</td><td>{row.selected?'Incluir':'Omitir'}</td></tr>)}</tbody></table></div>
 <div className="pager"><button disabled={!page} onClick={()=>setPage(n=>n-1)}>Anterior</button><button disabled={(page+1)*20>=data.length} onClick={()=>setPage(n=>n+1)}>Próxima</button></div></>}
 {summary?<p className="success">{summary.novas} novas · {summary.iguais} iguais · {summary.conflitos} conflitos · {summary.omitidas} omitidas</p>:<>
 <button className="primary" disabled={!data?.some(row=>row.selected)||task.busy} onClick={()=>void task.run(async()=>{const key=await requestKey(actor.id,'import',batch);setSummary(await rpc('commit_import',{batch,request_id:key.id}));key.done();done();})}>Confirmar lote recuperado</button>
 <label>Justificativa para cancelar<input value={reason} onChange={e=>setReason(e.target.value)}/></label>
 <button disabled={!reason.trim()||task.busy} onClick={()=>void task.run(async()=>{const args={batch,reason:reason.trim()};const key=await requestKey(actor.id,'cancel_import',args);await rpc('cancel_staged_import',{...args,request_id:key.id});key.done();done();close();})}>Cancelar lote</button></>}
 <button onClick={close}>Fechar</button></Panel>;
}
function ConflictReview({batch,actor,done,close}:{batch:string;actor:Profile;done:()=>void;close:()=>void}){
 const task=useTask();const [version,setVersion]=useState(0);const [selected,setSelected]=useState('');const [reason,setReason]=useState('');
 const {data,error}=useRead('import-conflicts',()=>rpc<{id:string;candidate:ImportRow['normalized'];current_piece:Record<string,unknown>;expected_version:string}[]>('import_conflicts',{batch}),[batch,version]);
 const row=data?.find(item=>item.id===selected);
 const changes=row?(Object.keys(editableFields) as EditableField[]).filter(key=>row.candidate[key]!==row.current_piece[key]):[];
 return <Panel><h2>Conferir divergências</h2><Notice error={error||task.error}/><label>Ficha<select value={selected} onChange={e=>{setSelected(e.target.value);setReason('');}}><option value="">Selecione</option>{data?.map(item=><option key={item.id} value={item.id}>{item.candidate.codigo_barras} · pág. {item.candidate.pagina_origem}</option>)}</select></label>
 {row&&<><div className="table-scroll"><table><thead><tr><th>Campo</th><th>Cadastro</th><th>Ficha importada</th></tr></thead><tbody>{changes.map(key=><tr key={key}><th>{editableFields[key]}</th><td>{String(row.current_piece[key]??'—')}</td><td>{String(row.candidate[key]??'—')}</td></tr>)}</tbody></table></div>
 {!changes.length&&<p>Revise a origem e o estado do cadastro antes de aprovar.</p>}
 <label>Justificativa<input value={reason} onChange={e=>setReason(e.target.value)}/></label><button className="primary" disabled={task.busy||!reason.trim()||!!row.current_piece.deleted_at} onClick={()=>void task.run(async()=>{
  const args={target:row.id,expected_version:row.expected_version,reason:reason.trim()};const key=await requestKey(actor.id,'resolve_conflict',args);
  await rpc('resolve_import_conflict',{...args,request_id:key.id});key.done();setSelected('');setVersion(n=>n+1);done();
 })}>Aplicar ficha importada</button></>}
 <button onClick={close}>Fechar</button></Panel>;
}
function Correction({row,piece,actor,done,close}:{row:Record<string,unknown>;piece:boolean;actor:Profile;done:()=>void;close:()=>void}){
 const task=useTask();
 const [preview,setPreview]=useState<Record<string,unknown>>();
 const [reason,setReason]=useState('');
 const order=(row.production_orders as {numero_op?:string}|null)?.numero_op??'';
 const path=(row.import_items as {import_files?:{storage_path?:string}}|null)?.import_files?.storage_path;
 const status=String(row.status??'');
 const available=piece||status==='completed';
 const [showLink,setShowLink]=useState('');const [timing,setTiming]=useState(false);
 const labels:Record<string,string>={descricao_artigo:'Descrição do artigo',descricao_cor:'Complemento de cor',cliente:'Cliente',pedido:'Pedido',numero_op:'Número oficial da OP',metragem_prevista:'Metragem prevista',actual_meters:'Metragem realizada',quality:'Segunda qualidade',quality_reason:'Motivo da segunda qualidade',observations:'Observações'};
 function submit(operation:string){void task.run(async()=>{
  if(!reason.trim())throw new Error('Informe a justificativa.');
  if(operation==='correct_piece'){
   const args={target:row.id,patch:preview,expected_version:row.updated_at,reason:reason.trim()};
   const key=await requestKey(actor.id,operation,args);await rpc(operation,{...args,request_id:key.id});key.done();
  }else{
   const data={...(preview??{}),reason:reason.trim(),expected_version:row.updated_at};
   const args={operation,target:row.id,data};const key=await requestKey(actor.id,operation,args);
   await rpc('inspection_action',{...args,request_id:key.id});key.done();
  }
  done();
 });}
 const before:Record<string,unknown>={...row,numero_op:order,quality:row.is_second_quality,quality_reason:row.second_quality_reason};
 return <Panel><h2>{piece?'Corrigir cadastro da peça':'Gerenciar revisão'} {piece&&String(row.codigo_barras)}</h2><Notice error={task.error}/>
 {path&&<div className="actions"><button onClick={()=>void task.run(async()=>{const {data,error}=await db.storage.from('microdata-pdfs').createSignedUrl(path,60);if(error)throw error;setShowLink(data.signedUrl);})}>Gerar acesso ao PDF original</button>{showLink&&<a href={showLink} target="_blank" rel="noreferrer">Abrir PDF por 60 segundos</a>}</div>}
 {available&&<form className="form-grid" onSubmit={e=>{e.preventDefault();const values=Object.fromEntries(new FormData(e.currentTarget));const key=piece?'metragem_prevista':'actual_meters';const number=decimal(String(values[key]));void task.run(async()=>{
  if(number===null||!piece&&number===0)throw new Error('Informe metragem válida.');
  setPreview({...values,[key]:number,...(!piece?{quality:values.quality==='yes'}:{})});
 });}}>
 {(piece?['descricao_artigo','descricao_cor','cliente','pedido','numero_op','metragem_prevista']:['actual_meters','quality','quality_reason','observations']).map(field=><label key={field}>{labels[field]}{field==='quality'?<select name={field} defaultValue={before.quality?'yes':'no'}><option value="no">Não</option><option value="yes">Sim</option></select>:<input name={field} defaultValue={typeof before[field]==='number'?String(before[field]).replace('.',','):String(before[field]??'')} required={field==='descricao_artigo'||field.includes('metragem')||field==='actual_meters'}/>}</label>)}
 <button disabled={task.busy}>Conferir alterações</button></form>}
 {preview&&<dl className="facts">{Object.entries(preview).filter(([field,value])=>value!==before[field]).map(([field,value])=>describe(labels[field],String(before[field]??'—')+' → '+String(value)))}</dl>}
 <label>Justificativa<input value={reason} required onChange={e=>setReason(e.target.value)}/></label>
 <div className="actions"><button onClick={close}>Voltar</button>{preview&&<button className="primary" disabled={task.busy||!reason.trim()} onClick={()=>submit(piece?'correct_piece':'correct')}>Confirmar correção</button>}
 {!piece&&<button disabled={task.busy||!reason.trim()} onClick={()=>{if(window.confirm('Confirma a exclusão lógica deste apontamento?'))submit('delete');}}>Excluir apontamento</button>}
 {!piece&&available&&<button onClick={()=>setTiming(open=>!open)}>{timing?'Ocultar horários':'Corrigir horários e recursos'}</button>}</div>
 {timing&&<TimingEditor row={row} actor={actor} done={done}/>}</Panel>;
}

interface Span {kind:'work'|'pause';started_at:string;ended_at:string;reviewer_id:string;machine_id:string;reason_id:string|null;details:string|null}
const localTimeFormat=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
function inputTime(value:string){return localTimeFormat.format(new Date(value)).replace(' ','T');}
function canonicalTime(value:string){
 const key=value.length===16?value+':00':value;
 const naive=Date.parse(key+'Z');
 let instant=naive;
 for(let n=0;n<3&&Number.isFinite(instant);n++){
  const offset=Date.parse(inputTime(new Date(instant).toISOString())+'Z')-instant;
  instant=naive-offset;
 }
 if(!Number.isFinite(instant)||inputTime(new Date(instant).toISOString())!==key)throw new Error('Horário inválido para America/Sao_Paulo.');
 return new Date(instant).toISOString();
}
function TimingEditor({row,actor,done}:{row:Record<string,unknown>;actor:Profile;done:()=>void}){
 const task=useTask();
 const {data,error}=useRead('inspection-timeline',()=>rpc<Span[]>('inspection_timeline',{target:row.id}),[row.id]);
 const {data:refs,error:refsError}=useRead('timing-references',()=>Promise.all([
  list<Profile>('profiles','id,full_name'),list<Machine>('machines','id,name'),list<PauseReason>('pause_reasons','id,name'),
 ]),[]);
 const [spans,setSpans]=useState<Span[]>();const [preview,setPreview]=useState<Span[]>();const [reason,setReason]=useState('');
 const items=spans??data?.map(span=>({...span,started_at:inputTime(span.started_at),ended_at:inputTime(span.ended_at)}))??[];
 function patch(index:number,value:Partial<Span>){setPreview(undefined);setSpans(items.map((span,i)=>i===index?{...span,...value}:span));}
 function options(values:{id:string;label:string}[],selected:string){return [...(selected&&!values.some(item=>item.id===selected)?[{id:selected,label:'Referência atual'}]:[]),...values].map(item=><option value={item.id} key={item.id}>{item.label}</option>);}
 return <section className="stack"><h2>Intervalos em horário de São Paulo</h2><Notice error={task.error||error||refsError}/>
 {items.map((span,index)=><fieldset key={index} className="form-grid"><legend>Intervalo {index+1}</legend>
 <label>Tipo<select value={span.kind} onChange={e=>patch(index,{kind:e.target.value==='pause'?'pause':'work'})}><option value="work">Trabalho</option><option value="pause">Pausa</option></select></label>
 <label>Início<input type="datetime-local" step="1" value={span.started_at} onChange={e=>patch(index,{started_at:e.target.value})}/></label>
 <label>Fim<input type="datetime-local" step="1" value={span.ended_at} onChange={e=>patch(index,{ended_at:e.target.value})}/></label>
 <label>Revisor<select value={span.reviewer_id} onChange={e=>patch(index,{reviewer_id:e.target.value})}>{options((refs?.[0]??[]).map(p=>({id:p.id,label:p.full_name})),span.reviewer_id)}</select></label>
 <label>Revisadeira<select value={span.machine_id} onChange={e=>patch(index,{machine_id:e.target.value})}>{options((refs?.[1]??[]).map(m=>({id:m.id,label:m.name})),span.machine_id)}</select></label>
 {span.kind==='pause'&&<><label>Motivo<select value={span.reason_id??''} onChange={e=>patch(index,{reason_id:e.target.value||null})}><option value="">Selecione</option>{options((refs?.[2]??[]).map(r=>({id:r.id,label:r.name})),span.reason_id??'')}</select></label><label>Detalhes<input value={span.details??''} onChange={e=>patch(index,{details:e.target.value})}/></label></>}
 <button onClick={()=>{setSpans(items.filter((_,i)=>i!==index));setPreview(undefined);}}>Remover intervalo</button></fieldset>)}
 <div className="actions"><button disabled={!items.length} onClick={()=>{const last=items[items.length-1];setSpans([...items,{...last,started_at:last.ended_at,ended_at:'',kind:'work',reason_id:null,details:null}]);setPreview(undefined);}}>Adicionar intervalo</button>
 <button disabled={!items.length||task.busy} onClick={()=>void task.run(async()=>{setPreview(items.map((span,i)=>{
  const original=data?.[i];
  return {...span,started_at:original&&inputTime(original.started_at)===span.started_at?original.started_at:canonicalTime(span.started_at),
   ended_at:original&&inputTime(original.ended_at)===span.ended_at?original.ended_at:canonicalTime(span.ended_at)};
 }));})}>Conferir horários</button></div>
 {preview&&<><div className="table-scroll"><table><thead><tr><th>Intervalo</th><th>Antes</th><th>Depois</th></tr></thead><tbody>{preview.map((span,i)=><tr key={i}><td>{span.kind==='work'?'Trabalho':'Pausa'}</td><td>{data?.[i]?dateTime(data[i].started_at)+' a '+dateTime(data[i].ended_at):'—'}</td><td>{dateTime(span.started_at)+' a '+dateTime(span.ended_at)}</td></tr>)}</tbody></table></div>
 <label>Justificativa da correção de horários<input value={reason} onChange={e=>setReason(e.target.value)}/></label>
 <button className="primary" disabled={task.busy||!reason.trim()} onClick={()=>void task.run(async()=>{
  const args={target:row.id,expected_version:row.updated_at,reason:reason.trim(),timeline:preview};
  const key=await requestKey(actor.id,'correct_timing',args);await rpc('correct_inspection_timing',{...args,request_id:key.id});key.done();done();
 })}>Confirmar horários</button></>}</section>;
}
createRoot(document.getElementById('root')!).render(<HashRouter><QueryClientProvider client={cache}><App/></QueryClientProvider></HashRouter>);
