import { createClient } from 'npm:@supabase/supabase-js@2.95.3';
import { extractOriginal } from '../_shared/extract-original.ts';

Deno.serve(async request => {
  const origin=request.headers.get('Origin')??'';
  const origins=(Deno.env.get('REVISAO_ALLOWED_ORIGINS')??'').split(',').map(value=>value.trim()).filter(Boolean);
  const headers={
    'Content-Type':'application/json',
    'Access-Control-Allow-Origin':origins.includes(origin)?origin:'',
    'Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info',
    'Access-Control-Allow-Methods':'POST, OPTIONS',
    Vary:'Origin',
  };
  const reply=(status:number,body:unknown)=>new Response(JSON.stringify(body),{status,headers});
  if(origin&&!origins.includes(origin))return reply(403,{error:'Origem não autorizada.'});
  if(request.method==='OPTIONS')return new Response(null,{status:204,headers});
  if(request.method!=='POST')return reply(405,{error:'Método inválido.'});
  try{
    const token=request.headers.get('Authorization')?.match(/^Bearer (.+)$/i)?.[1];
    if(!token)return reply(401,{error:'Sessão obrigatória.'});
    const url=Deno.env.get('SUPABASE_URL')!;
    const client=createClient(url,Deno.env.get('SUPABASE_ANON_KEY')!,{
      auth:{persistSession:false,autoRefreshToken:false},global:{headers:{Authorization:'Bearer '+token}},
    });
    const {data:{user},error:authError}=await client.auth.getUser(token);
    if(authError||!user)return reply(401,{error:'Sessão inválida.'});
    const {data:validSession}=await client.rpc('current_session_is_active');
    const {data:profile}=await client.from('profiles').select('role,active,must_change_password').eq('id',user.id).single();
    if(!validSession||!profile?.active||profile.must_change_password||profile.role!=='admin')return reply(403,{error:'Acesso negado.'});
    const raw=await request.text();
    if(raw.length>2048)return reply(413,{error:'Requisição grande demais.'});
    const {batch,sha256,orphan}=JSON.parse(raw);
    const server=createClient(url,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,{auth:{persistSession:false,autoRefreshToken:false}});
    if(orphan!==undefined){
      if(typeof orphan!=='string')return reply(400,{error:'Caminho inválido.'});
      const {data:claimed,error:claimError}=await client.rpc('claim_orphan_pdf',{object_name:orphan});
      if(claimError||!claimed)return reply(409,{error:'PDF indisponível para limpeza.'});
      const {error:removalError}=await server.storage.from('microdata-pdfs').remove([orphan]);
      if(removalError)return reply(502,{error:'Remoção pendente. Atualize a lista e tente novamente.'});
      const {data:removed,error:finishError}=await server.rpc('finish_orphan_pdf',{object_name:orphan});
      if(finishError||!removed)return reply(502,{error:'Confirmação da remoção pendente.'});
      return reply(200,{ok:true});
    }
    if(typeof batch!=='string'||!/^[a-f0-9-]{36}$/.test(batch)||typeof sha256!=='string'||!/^[a-f0-9]{64}$/.test(sha256))
      return reply(400,{error:'Arquivo inválido.'});
    const path=batch+'/'+sha256+'.pdf';
    const {data:object,error}=await client.storage.from('microdata-pdfs').download(path);
    if(error||!object)return reply(404,{error:'Original não encontrado.'});
    if(object.size<8||object.size>25*1024*1024||object.type.split(';')[0]!=='application/pdf')return reply(422,{error:'Formato ou tamanho inválido.'});
    const buffer=await object.arrayBuffer();
    if(new TextDecoder().decode(buffer.slice(0,5))!=='%PDF-')return reply(422,{error:'Assinatura PDF inválida.'});
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',buffer)),b=>b.toString(16).padStart(2,'0')).join('');
    if(hash!==sha256)return reply(422,{error:'Conteúdo divergente do identificador.'});
    let extraction;
    try { extraction=await extractOriginal(new Uint8Array(buffer)); }
    catch { return reply(422,{error:'Extração do PDF original indisponível ou inválida.'}); }
    const {error:receiptError}=await server.rpc('attest_import_file',{actor:user.id,batch,sha256,extraction});
    if(receiptError)return reply(409,{error:'Não foi possível registrar a validação do original.'});
    return reply(200,{ok:true});
  }catch{
    return reply(400,{error:'Não foi possível validar o arquivo.'});
  }
});
