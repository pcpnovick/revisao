import { createClient } from 'npm:@supabase/supabase-js@2.95.3';

Deno.serve(async req => {
  const origin=req.headers.get('Origin')??'';
  const origins=(Deno.env.get('REVISAO_ALLOWED_ORIGINS')??'').split(',').map(s=>s.trim()).filter(Boolean);
  const headers={
    'Content-Type':'application/json',
    'Access-Control-Allow-Origin':origins.includes(origin)?origin:'',
    'Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info',
    'Access-Control-Allow-Methods':'POST, OPTIONS',
    Vary:'Origin',
  };
  const reply=(status:number,body:unknown)=>new Response(JSON.stringify(body),{status,headers});
  if(origin&&!origins.includes(origin))return reply(403,{error:'Origem não autorizada.'});
  if(req.method==='OPTIONS')return new Response(null,{status:204,headers});
  if(req.method!=='POST')return reply(405,{error:'Método inválido.'});
  try {
    const token=req.headers.get('Authorization')?.match(/^Bearer (.+)$/i)?.[1];
    if(!token)return reply(401,{error:'Sessão obrigatória.'});
    const client=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
      {auth:{persistSession:false,autoRefreshToken:false}});
    const {data:{user},error:authError}=await client.auth.getUser(token);
    if(authError||!user)return reply(401,{error:'Sessão inválida.'});
    const {data:profile,error:profileError}=await client.from('profiles').select('active,role,must_change_password').eq('id',user.id).single();
    if(profileError||!profile.active)return reply(403,{error:'Acesso negado.'});
    const raw=await req.text();
    if(raw.length>4096)return reply(413,{error:'Requisição muito grande.'});
    const {action,password,login,full_name,role}=JSON.parse(raw);
    if(typeof password!=='string'||password.length<12||password.length>72)return reply(400,{error:'Senha deve ter de 12 a 72 caracteres.'});
    if(action==='change'){
      if(!profile.must_change_password)return reply(409,{error:'Nenhuma troca de senha pendente.'});
      const {error}=await client.auth.admin.updateUserById(user.id,{password});
      if(error)return reply(400,{error:'Falha ao atualizar a senha.'});
      const update=await client.from('profiles').update({must_change_password:false,updated_at:new Date().toISOString()}).eq('id',user.id);
      if(update.error)return reply(500,{error:'Senha atualizada. A liberação da conta precisa ser repetida.'});
      return reply(200,{ok:true});
    }
    if(profile.role!=='admin'||profile.must_change_password)return reply(403,{error:'Acesso negado.'});
    if(action!=='create')return reply(400,{error:'Ação inválida.'});
    const normalized=typeof login==='string'?login.trim().toLowerCase():'';
    const name=typeof full_name==='string'?full_name.trim():'';
    if(!/^[a-z0-9._-]{3,40}$/.test(normalized)||!name||name.length>120||!['admin','revisor'].includes(role))
      return reply(400,{error:'Dados cadastrais inválidos.'});
    const {data:created,error}=await client.auth.admin.createUser({
      email:normalized+'@revisao.ecosimple.invalid',password,email_confirm:true,
    });
    if(error||!created.user)return reply(400,{error:'Não foi possível criar o usuário.'});
    const inserted=await client.from('profiles').insert({id:created.user.id,login:normalized,full_name:name,role});
    if(inserted.error){
      await client.auth.admin.deleteUser(created.user.id);
      return reply(500,{error:'Falha ao criar o perfil.'});
    }
    await client.from('audit_logs').insert({actor_id:user.id,action:'create',entity_type:'profile',entity_id:created.user.id,after_data:{login:normalized,role}});
    return reply(201,{ok:true});
  } catch {
    return reply(400,{error:'Não foi possível processar a requisição.'});
  }
});
