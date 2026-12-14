import {test,expect} from '@playwright/test';
import {readFile} from 'node:fs/promises';

test('gera Excel de indicadores e rastreabilidade usando dados sintéticos',async({page})=>{
 const actor='12345678-0000-4000-9000-000000000005';
 const code='900000000001001';
 const machine={id:'12345678-0000-4000-9000-000000000009',code:'R1',name:'Revisadeira Um',active:true};
 const totals={pieces:1,meters:42.5,expected:50,second_pieces:0,second_meters:0,net_hours:1,productivity:42.5};
 const profile={id:actor,login:'admin.sintetico',full_name:'Admin Sintético',active:true,must_change_password:false,role:'admin'};
 const session={access_token:'a.b.c',refresh_token:'synthetic-admin',token_type:'bearer',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,user:{id:actor,aud:'authenticated',role:'authenticated'}};
 await page.addInitScript(value=>{localStorage.setItem('sb-127-auth-token',JSON.stringify(value));},session);
 await page.route('http://127.0.0.1:54399/**',async route=>{
  const request=route.request(), endpoint=new URL(request.url()).pathname.split('/').at(-1);
  const headers={'access-control-allow-origin':'*','access-control-allow-methods':'GET, POST, OPTIONS','access-control-allow-headers':'*','content-type':'application/json'};
  if(request.method()==='OPTIONS')return route.fulfill({status:204,headers});
  if(request.method()==='HEAD')return route.fulfill({status:200,headers:{...headers,'content-range':'*/0'}});
  const data:Record<string,unknown>={
   profiles:profile,current_session_is_active:true,machines:[machine],
   machine_production_report:{totals,machines:[{...machine,...totals}],daily:[{day_key:'2026-12-10',...totals}]},
   dashboard_summary:{pieces:1,meters:42.5,expected:50,second_pieces:0,second_meters:0,net_hours:1,productivity:42.5,trend:[{day:'2026-12-10',pieces:1,meters:42.5,second_meters:0}],pauses:[]},
   dashboard_breakdown:{activity_hours:1,rows:[{label:'2026-12-10',pieces:1,meters:42.5,expected:50,second_meters:0}]},
   traceability_report:{piece:{codigo_barras:code,artigo:'00001',cliente:'Cliente sintético',descricao_completa:'Tecido sintético',metragem_prevista:50,tear:'00001'},
    source:{file:'sintetico.pdf',page:1,block:1,print_date:'2026-12-10',imported_at:'2026-12-10T15:00:00Z',official_order:null,parser:'microdata-v1'},reviews:[],yarns:[]},
  };
  return route.fulfill({status:200,headers,body:JSON.stringify(data[endpoint??'']??[])});
 });
 await page.goto('/revisao/#/relatorios',{waitUntil:'domcontentloaded'});
 await expect(page.getByRole('heading',{name:'Relatório geral de produção'})).toBeVisible();
 await page.getByRole('button',{name:'Por revisadeira',exact:true}).click();
 await page.getByRole('combobox',{name:'Revisadeira',exact:true}).selectOption(machine.id);
 const filtered=page.waitForRequest(request=>request.url().endsWith('/machine_production_report')&&request.postDataJSON()?.machine===machine.id);
 await page.getByRole('button',{name:'Aplicar filtros'}).click();
 await filtered;
 await expect(page.getByRole('rowheader',{name:'R1 · Revisadeira Um'})).toBeVisible();
 await checkDownload('ecosimple-producao.xlsx');
 await page.getByRole('button',{name:'Indicadores',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Conclusões por dia'})).toBeVisible();
 async function checkDownload(name:string){
  const download=page.waitForEvent('download');
  await page.getByRole('button',{name:'Exportar Excel'}).click();
  const file=await download;
  expect(file.suggestedFilename()).toBe(name);
  const path=await file.path();
  expect(path).toBeTruthy();
  const bytes=await readFile(path!);
  expect(bytes.subarray(0,4).toString('hex')).toBe('504b0304');
  expect(bytes.length).toBeGreaterThan(1000);
 }
 await checkDownload('ecosimple-revisao.xlsx');
 await page.getByRole('button',{name:'Inventário e rastreabilidade'}).click();
 await page.getByRole('combobox',{name:'Tipo de relatório'}).selectOption('trace');
 await page.getByRole('textbox',{name:'Código de barras'}).fill(code);
 await page.getByRole('button',{name:'Gerar relatório'}).click();
 await expect(page.getByRole('heading',{name:'Ficha e origem'})).toBeVisible();
 await expect(page.getByRole('cell',{name:code})).toBeVisible();
 await checkDownload('ecosimple-revisao-trace.xlsx');
 const rendered=await page.pdf({preferCSSPageSize:true});
 expect(rendered.subarray(0,5).toString('ascii')).toBe('%PDF-');
 expect(rendered.length).toBeGreaterThan(5000);
});

test('aplica seleções pesquisadas e só remove órfão depois da confirmação',async({page})=>{
 const actor='12345678-0000-4000-9000-000000000006';
 const orphan='12345678-0000-4000-9000-000000000007/'+'a'.repeat(64)+'.pdf';
 const profile={id:actor,login:'admin.sintetico',full_name:'Admin Sintético',active:true,must_change_password:false,role:'admin'};
 const expires=Math.floor(Date.now()/1000)+3600;
 const accessToken=[{alg:'HS256',typ:'JWT'},{sub:actor,role:'authenticated',exp:expires}]
  .map(value=>Buffer.from(JSON.stringify(value)).toString('base64url')).join('.')+'.synthetic';
 const session={access_token:accessToken,refresh_token:'synthetic-admin',token_type:'bearer',expires_in:3600,expires_at:expires,user:{id:actor,aud:'authenticated',role:'authenticated'}};
 await page.addInitScript(value=>localStorage.setItem('sb-127-auth-token',JSON.stringify(value)),session);
 let removed=0;
 const applied:unknown[]=[];
 await page.route('http://127.0.0.1:54399/**',async route=>{
  const request=route.request(), endpoint=new URL(request.url()).pathname.split('/').at(-1);
  const headers={'access-control-allow-origin':'*','access-control-allow-methods':'GET, POST, OPTIONS','access-control-allow-headers':'*','content-type':'application/json'};
  if(request.method()==='OPTIONS')return route.fulfill({status:204,headers});
  if(request.method()==='HEAD')return route.fulfill({status:200,headers:{...headers,'content-range':'*/0'}});
  const payload=request.method()==='POST'?request.postDataJSON():null;
  if(endpoint==='board_page'&&payload?.filters?.cliente)applied.push(payload.filters);
  if(endpoint==='verify-import'){
   expect(payload.orphan).toBe(orphan);removed++;
  }
  const data:Record<string,unknown>={
   profiles:profile,current_session_is_active:true,
   board_page:{rows:[],count:0,meters:0,next_cursor:null},
   filter_choices:payload?.search==='sintético'?[{value:'Cliente Sintético, Setor A'},{value:'Cliente Sintético B'}]:[],
   list_orphan_pdfs:removed?[]:[{path:orphan,created_at:'2026-04-01T00:00:00Z',pending:false}],
   'verify-import':{ok:true},
  };
  return route.fulfill({status:200,headers,body:JSON.stringify(data[endpoint??'']??[])});
 });
 await page.goto('/revisao/#/gestao',{waitUntil:'domcontentloaded'});
 await page.getByText('Mais filtros',{exact:true}).click();
 await page.getByRole('combobox',{name:'Campo'}).selectOption('cliente');
 await page.getByRole('textbox',{name:'Buscar opções'}).fill('sintético');
 await page.getByRole('button',{name:'Cliente Sintético, Setor A',exact:true}).click();
 await page.getByRole('button',{name:'Cliente Sintético B',exact:true}).click();
 await page.getByRole('button',{name:'Aplicar',exact:true}).click();
 await expect.poll(()=>applied).toContainEqual({cliente:['Cliente Sintético, Setor A','Cliente Sintético B']});
 await page.getByRole('button',{name:'Importar OPs'}).click();
 await page.route(/\/assets\/pdf-[^/]+\.js$/,route=>route.fulfill({status:404,body:'Módulo ausente'}));
 await page.locator('input[type=file]').setInputFiles({name:'sintetico.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.7')});
 await expect(page.getByRole('alert')).toContainText('Não foi possível carregar o leitor de PDFs.');
 await expect(page.getByRole('button',{name:'Atualizar página'})).toBeVisible();
 await page.getByRole('button',{name:'Conferir PDFs órfãos'}).click();
 await page.getByRole('button',{name:'Selecionar para remoção'}).click();
 expect(removed).toBe(0);
 await page.getByRole('button',{name:'Confirmar exclusão definitiva'}).click();
 await expect(page.getByText('Nenhum PDF elegível.')).toBeVisible();
 expect(removed).toBe(1);
});
