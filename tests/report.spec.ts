import {test,expect} from '@playwright/test';
import {readFile} from 'node:fs/promises';

test('gera Excel de indicadores e rastreabilidade usando dados sintéticos',async({page})=>{
 const actor='12345678-0000-4000-9000-000000000005';
 const code='900000000001001';
 const profile={id:actor,login:'admin.sintetico',full_name:'Admin Sintético',active:true,must_change_password:false,role:'admin'};
 const session={access_token:'a.b.c',refresh_token:'synthetic-admin',token_type:'bearer',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,user:{id:actor,aud:'authenticated',role:'authenticated'}};
 await page.addInitScript(value=>{localStorage.setItem('sb-127-auth-token',JSON.stringify(value));},session);
 await page.route('http://127.0.0.1:54399/**',async route=>{
  const request=route.request(), endpoint=new URL(request.url()).pathname.split('/').at(-1);
  const headers={'access-control-allow-origin':'*','access-control-allow-methods':'GET, POST, OPTIONS','access-control-allow-headers':'*','content-type':'application/json'};
  if(request.method()==='OPTIONS')return route.fulfill({status:204,headers});
  if(request.method()==='HEAD')return route.fulfill({status:200,headers:{...headers,'content-range':'*/0'}});
  const data:Record<string,unknown>={
   profiles:profile,current_session_is_active:true,
   dashboard_summary:{pieces:1,meters:42.5,expected:50,second_pieces:0,second_meters:0,net_hours:1,productivity:42.5,trend:[{day:'2026-12-10',pieces:1,meters:42.5,second_meters:0}],pauses:[]},
   dashboard_breakdown:{activity_hours:1,rows:[{label:'2026-12-10',pieces:1,meters:42.5,expected:50,second_meters:0}]},
   traceability_report:{piece:{codigo_barras:code,artigo:'00001',cliente:'Cliente sintético',descricao_completa:'Tecido sintético',metragem_prevista:50,tear:'00001'},
    source:{file:'sintetico.pdf',page:1,block:1,print_date:'2026-12-10',imported_at:'2026-12-10T15:00:00Z',official_order:null,parser:'microdata-v1'},reviews:[],yarns:[]},
  };
  return route.fulfill({status:200,headers,body:JSON.stringify(data[endpoint??'']??[])});
 });
 await page.goto('/revisao/#/relatorios',{waitUntil:'domcontentloaded'});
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
