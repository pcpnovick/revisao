import { createClient } from '@supabase/supabase-js';
export const configured=Boolean(import.meta.env.VITE_SUPABASE_URL && import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY);
export const db=createClient(import.meta.env.VITE_SUPABASE_URL||'http://127.0.0.1:54321',import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY||'local-unconfigured');
export const account=(login:string)=>login.trim().toLowerCase()+'@revisao.ecosimple.invalid';
export const meters=(n:number|null|undefined)=>n==null?'—':new Intl.NumberFormat('pt-BR',{maximumFractionDigits:3,minimumFractionDigits:2}).format(n)+' m';
export const dateTime=(value:string)=>new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'medium',timeZone:'America/Sao_Paulo'}).format(new Date(value));
export function explain(error:unknown) {
 const message=error && typeof error==='object' && 'message' in error?String(error.message):String(error);
 return ({MACHINE_BUSY:'A revisadeira já está em uso.',REVIEWER_BUSY:'Já existe uma revisão em execução para você.',FORBIDDEN:'Acesso não autorizado.',ALREADY_COMPLETED:'A peça já possui revisão concluída.',NOT_FOUND:'Registro não encontrado.'} as Record<string,string>)[message]??message;
}
export async function rpc<T>(name:string,args:Record<string,unknown>):Promise<T>{
 const {data,error}=await db.rpc(name,args);
 if(error) throw error;
 return data as T;
}
export function requestKey(actor:string, operation:string, args:unknown) {
 const key='revisao:'+actor+':'+operation;
 const payload=JSON.stringify(args);
 const raw=sessionStorage.getItem(key);
 const saved=raw?JSON.parse(raw) as {payload:string;id:string}:null;
 const id=saved?.payload===payload?saved.id:crypto.randomUUID();
 sessionStorage.setItem(key,JSON.stringify({payload,id}));
 return {id,done:()=>sessionStorage.removeItem(key)};
}
export function clearDrafts(){
 for(const key of Object.keys(sessionStorage)) if(key.startsWith('revisao:')) sessionStorage.removeItem(key);
}
export interface Profile { id:string; login:string; full_name:string; active:boolean; must_change_password:boolean; role:'admin'|'revisor' }
export interface Machine {id:string;code:string;name:string}
export interface PauseReason {id:string;name:string;requires_details:boolean}
export interface Piece {id:string;codigo_barras:string;tear:string;artigo:string;cliente:string;cor:string;pedido:string;ligamento_tear:string;descricao_completa:string;situacao_microdata:string;item:string;numero_peca:string;metragem_prevista:number}
export interface Scan {found:boolean;piece?:Piece;status?:string;server_time:string;reinspection?:boolean;inspection?:{id:string;started_at:string;machine_id:string;reviewer_id:string;pause_reason:string|null;actual_meters:number|null;quality:boolean|null}}
export const states:Record<string,string>={waiting:'Aguardando',running:'Em revisão',paused:'Pausada',completed:'Concluída',cancelled:'Cancelada'};
