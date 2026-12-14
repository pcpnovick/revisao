import { createClient } from '@supabase/supabase-js';
export const configured=Boolean(import.meta.env.VITE_SUPABASE_URL && import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY);
export const db=createClient(import.meta.env.VITE_SUPABASE_URL||'http://127.0.0.1:54321',import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY||'local-unconfigured');
export function account(login:string){
 const value=login.trim().toLowerCase();
 if(/^[a-z0-9._-]{3,40}$/.test(value))return value+'@revisao.ecosimple.invalid';
 return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)&&value.length<=254?value:null;
}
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
export async function requestKey(actor:string, operation:string, args:unknown) {
 const data=new TextEncoder().encode(JSON.stringify(args));
 const digest=await crypto.subtle.digest('SHA-256',data);
 const hash=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
 const key='revisao:'+actor+':operation:'+operation+':'+hash;
 const raw=sessionStorage.getItem(key);
 const saved=raw?JSON.parse(raw) as {expires:number;id:string}:null;
 const id=saved&&saved.expires>Date.now()?saved.id:crypto.randomUUID();
 sessionStorage.setItem(key,JSON.stringify({id,expires:Date.now()+12*3600000}));
 return {id,done:()=>sessionStorage.removeItem(key)};
}
export function clearDrafts(){
 for(const key of Object.keys(sessionStorage)) if(key.startsWith('revisao:')) sessionStorage.removeItem(key);
}
export interface Profile { id:string; login:string; full_name:string; active:boolean; must_change_password:boolean; role:'admin'|'revisor' }
export interface Machine {id:string;code:string;name:string}
export interface PauseReason {id:string;name:string;requires_details:boolean}
export const states:Record<string,string>={waiting:'Aguardando',running:'Em revisão',paused:'Pausada',completed:'Concluída',cancelled:'Cancelada'};
