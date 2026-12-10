import {test,expect} from '@playwright/test';

test('carrega rota interna e mantém o formulário utilizável em cinco larguras',async({page})=>{
 await page.route('http://127.0.0.1:54399/**',route=>route.fulfill({
  status:400, headers:{'access-control-allow-origin':'*','content-type':'application/json'},
  body:JSON.stringify({error:'invalid_grant',error_description:'Invalid credentials'}),
 }));
 await page.goto('/revisao/#/gestao');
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
 await page.reload();
 await expect(page.getByRole('heading',{name:'Revisão de tecidos'})).toBeVisible();
});
