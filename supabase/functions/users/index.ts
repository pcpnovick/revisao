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
    const {action,password,login,full_name,role,target,active,reason}=JSON.parse(raw);
    if(['create','change','reset'].includes(action)&&(typeof password!=='string'||password.length<12||new TextEncoder().encode(password).length>72))
      return reply(400,{error:'Use pelo menos 12 caracteres e até 72 bytes.'});
    const {data:claims,error:claimsError}=await client.auth.getClaims(token);
    const sessionId=claims?.claims.session_id;
    if(claimsError||typeof sessionId!=='string')return reply(401,{error:'Sessão inválida.'});
    const {data:allowed,error:rateError}=await client.rpc('reserve_user_action',{actor:user.id});
    if(rateError||!allowed)return reply(429,{error:'Limite de requisições. Aguarde um minuto.'});
    const tokenClient=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_ANON_KEY')!,{
      auth:{persistSession:false,autoRefreshToken:false},global:{headers:{Authorization:'Bearer '+token}},
    });
    const {data:validSession,error:sessionError}=await tokenClient.rpc('current_session_is_active');
    if(sessionError||!validSession)return reply(401,{error:'Sessão encerrada.'});
    if(action==='change'){
      if(!profile.must_change_password)return reply(409,{error:'Nenhuma troca de senha pendente.'});
      // Updating as the signed-in user preserves this session. An admin password
      // update revokes it before manage_profile can complete the transition.
      const changed=await fetch(new URL('/auth/v1/user',Deno.env.get('SUPABASE_URL')!),{
        method:'PUT',
        headers:{apikey:Deno.env.get('SUPABASE_ANON_KEY')!,Authorization:'Bearer '+token,'Content-Type':'application/json'},
        body:JSON.stringify({password}),
      });
      if(!changed.ok){
        const failure=await changed.json().catch(()=>null);
        const code=failure?.error_code??failure?.code;
        console.warn('Password update rejected',changed.status,typeof code==='string'&&/^[a-z_]+$/.test(code)?code:'unknown');
        return reply(changed.status===401||changed.status===403?401:400,{
          error:code==='same_password'?'Escolha uma senha diferente da atual.':'Falha ao atualizar a senha.',
        });
      }
      await changed.body?.cancel();
      const update=await client.rpc('manage_profile',{actor:user.id,target:user.id,operation:'complete',patch:{session_id:sessionId},reason:null});
      if(update.error){
        console.error('Password change profile transition failed',update.error.code);
        return reply(500,{error:'Senha atualizada. Entre com a nova senha e tente concluir a troca novamente.'});
      }
      return reply(200,{ok:true});
    }
    if(profile.role!=='admin'||profile.must_change_password)return reply(403,{error:'Acesso negado.'});
    if(action==='edit'||action==='reset'){
      if(typeof target!=='string'||typeof reason!=='string'||!reason.trim())return reply(400,{error:'Informe o usuário e a justificativa.'});
      if(action==='reset'&&target===user.id)return reply(400,{error:'Outro administrador precisa redefinir sua senha.'});
      const transition=await client.rpc('manage_profile',{actor:user.id,target,operation:action,patch:action==='edit'?{full_name,role,active}:{},reason});
      if(transition.error)return reply(409,{error:transition.error.message});
      if(action==='reset'){
        const updated=await client.auth.admin.updateUserById(target,{password});
        if(updated.error)return reply(500,{error:'Conta bloqueada para troca. Repita a redefinição da senha temporária.'});
        const released=await client.rpc('manage_profile',{actor:user.id,target,operation:'reset_done',patch:{},reason});
        if(released.error)return reply(500,{error:'Conta bloqueada para troca. Repita a redefinição para revogar e liberar as sessões.'});
      }
      return reply(200,{ok:true});
    }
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
