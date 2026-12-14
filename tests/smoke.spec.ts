import {test,expect} from '@playwright/test';

test('carrega rota interna e mantém o formulário utilizável em cinco larguras',async({page})=>{
 await page.route('http://127.0.0.1:54399/**',route=>{
  const headers={'access-control-allow-origin':'*','access-control-allow-methods':'POST, OPTIONS','access-control-allow-headers':'*','content-type':'application/json'};
  if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers});
  return route.fulfill({status:400,headers,body:JSON.stringify({error:'invalid_grant',error_description:'Invalid credentials'})});
 });
 await page.goto('/revisao/#/gestao',{waitUntil:'domcontentloaded'});
 for(const width of [360,768,1024,1440,1920]){
  await page.setViewportSize({width,height:900});
  await expect(page.getByRole('heading',{name:'Revisão de tecidos'})).toBeVisible();
  await expect(page.getByRole('img',{name:'Ecosimple'})).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
 }
 await page.getByRole('textbox',{name:'Login'}).fill('a');
 await page.getByLabel('Senha').fill('senha-sintetica');
 await page.getByRole('button',{name:'Entrar'}).click();
 await expect(page.getByRole('alert')).toContainText('Login ou senha inválidos.');
 for(const [input,email] of [['  ADMIN@EXAMPLE.COM  ','admin@example.com'],['  REVISOR.1  ','revisor.1@revisao.ecosimple.invalid']]){
  await page.getByRole('textbox',{name:'Login ou e-mail'}).fill(input);
  const request=page.waitForRequest(req=>req.url().includes('/auth/v1/token')&&req.method()==='POST');
  await page.getByRole('button',{name:'Entrar'}).click();
  expect((await request).postDataJSON().email).toBe(email);
  await expect(page.getByRole('alert')).toContainText('Não foi possível entrar.');
 }
 await page.reload({waitUntil:'domcontentloaded'});
 await expect(page.getByRole('heading',{name:'Revisão de tecidos'})).toBeVisible();
});

test('informa quando uma conta autenticada ainda não tem perfil na Revisão',async({page})=>{
 const actor='12345678-0000-4000-9000-000000000009';
 const expires=Math.floor(Date.now()/1000)+3600;
 const token=[{alg:'HS256',typ:'JWT'},{sub:actor,role:'authenticated',exp:expires}]
  .map(value=>Buffer.from(JSON.stringify(value)).toString('base64url')).join('.')+'.synthetic';
 const session={access_token:token,refresh_token:'synthetic',token_type:'bearer',expires_in:3600,expires_at:expires,user:{id:actor}};
 await page.addInitScript(value=>localStorage.setItem('sb-127-auth-token',JSON.stringify(value)),session);
 await page.route('http://127.0.0.1:54399/**',route=>{
  const req=route.request();
  const headers={'access-control-allow-origin':'*','access-control-allow-methods':'GET, POST, OPTIONS','access-control-allow-headers':'*'};
  if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
  return route.fulfill({status:200,headers,json:req.url().includes('/current_session_is_active')?false:[]});
 });
 await page.goto('/revisao/',{waitUntil:'domcontentloaded'});
 await expect(page.getByRole('alert')).toContainText('Seu perfil na Revisão ainda precisa ser vinculado.');
});

test('terminal por teclado, pausa, retomada, finalização e solicitação PCP',async({page})=>{
 const actor='12345678-0000-4000-9000-000000000001';
 const machine='12345678-0000-4000-9000-000000000002';
 const inspection='12345678-0000-4000-9000-000000000003';
 const reason='12345678-0000-4000-9000-000000000004';
 const code='905000000001001';
 const now=new Date().toISOString();
 const profile={id:actor,login:'sintetico',full_name:'Revisor Sintético',active:true,must_change_password:false,role:'revisor'};
 const session={access_token:'a.b.c',refresh_token:'synthetic',token_type:'bearer',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,user:{id:actor,aud:'authenticated',role:'authenticated'}};
 await page.addInitScript(value=>{localStorage.setItem('sb-127-auth-token',JSON.stringify(value));},session);
 let status='waiting';const operations:string[]=[];
 await page.route('http://127.0.0.1:54399/**',async route=>{
  const req=route.request();
  const {pathname}=new URL(req.url());
  const headers={'access-control-allow-origin':'*','access-control-allow-methods':'GET, POST, OPTIONS','access-control-allow-headers':'*','content-type':'application/json'};
  if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
  const json=(body:unknown)=>route.fulfill({status:200,headers,body:JSON.stringify(body)});
  if(pathname.endsWith('/profiles'))return json(profile);
  if(pathname.endsWith('/current_session_is_active'))return json(true);
  if(pathname.endsWith('/terminal_resources'))return json([{id:machine,code:'R1',name:'Revisadeira 1',busy:status==='running'}]);
  if(pathname.endsWith('/pause_reasons'))return json([{id:reason,name:'Fim de turno',requires_details:false}]);
  if(pathname.endsWith('/app_settings'))return json([]);
  if(pathname.endsWith('/find_piece_by_barcode')){
   if(req.postDataJSON().code!==code)return json({found:false,server_time:now});
   return json({found:true,status,server_time:now,piece:{id:'synthetic-piece',codigo_barras:code,descricao_completa:'Tecido sintético',metragem_prevista:0,tear:'E00001',artigo:'00001',cor:'01',ligamento_tear:'TELA',situacao_microdata:'000',item:'1',numero_peca:'1'},inspection:status==='waiting'?null:{id:inspection,reviewer_id:actor,machine_id:machine,started_at:now,pause_reason:null,actual_meters:null,quality:null}});
  }
  if(pathname.endsWith('/inspection_action')){
   const body=req.postDataJSON();
   operations.push(body.operation);
   if(body.operation==='start'||body.operation==='resume')status='running';
   if(body.operation==='pause')status='paused';
   if(body.operation==='finish'){expect(body.data.actual_meters).toBe(14.5);expect(body.data.quality).toBe(false);status='completed';}
   return json({inspection:{id:inspection},server_time:now});
  }
  if(pathname.endsWith('/request_piece_registration'))return json({found:false,id:'synthetic-request'});
  return json([]);
 });
 await page.setViewportSize({width:360,height:900});
 await page.goto('/revisao/#/terminal',{waitUntil:'domcontentloaded'});
 await page.getByRole('combobox',{name:'Revisadeira',exact:true}).selectOption(machine);
 await page.getByLabel('OP / Código de barras').fill(code);
 await page.getByLabel('OP / Código de barras').press('Enter');
 await expect(page.getByText('Metragem prevista zero na ficha de origem.')).toBeVisible();
 await page.getByLabel('Confirme que a revisadeira').check();
 await page.getByRole('button',{name:'Iniciar revisão'}).click();
 await page.getByRole('combobox',{name:'Motivo',exact:true}).selectOption(reason);
 await page.getByRole('button',{name:'Pausar',exact:true}).click();
 await page.getByRole('button',{name:'Retomar',exact:true}).click();
 await page.getByLabel('Metros revisados').fill('14,5');
 await expect(page.getByRole('button',{name:'Finalizar',exact:true})).toBeDisabled();
 await page.getByRole('combobox',{name:'Segunda qualidade?'}).selectOption('no');
 await page.context().setOffline(true);
 await expect(page.getByText('Sem conexão. Reconecte para registrar operações.')).toBeVisible();
 await expect(page.getByRole('button',{name:'Finalizar',exact:true})).toBeDisabled();
 await page.context().setOffline(false);
 await page.reload({waitUntil:'domcontentloaded'});
 await page.getByLabel('OP / Código de barras').fill(code);
 await page.getByLabel('OP / Código de barras').press('Enter');
 await expect(page.getByLabel('Metros revisados')).toHaveValue('14,5');
 await page.getByRole('button',{name:'Finalizar',exact:true}).click();
 await expect(page.getByText('Revisão concluída · '+code,{exact:false})).toBeVisible();
 await expect(page.getByLabel('OP / Código de barras')).toBeFocused();
 await page.getByLabel('OP / Código de barras').fill('905000000001002');
 await page.getByRole('button',{name:'Buscar peça'}).click();
 await page.getByRole('button',{name:'Solicitar cadastro ao PCP'}).click();
 await expect(page.getByText('Solicitação registrada para o PCP.')).toBeVisible();
 expect(operations).toEqual(['start','pause','resume','finish']);
});
