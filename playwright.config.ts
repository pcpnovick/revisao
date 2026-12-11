import { defineConfig } from '@playwright/test';

const port=Number(process.env.PLAYWRIGHT_PORT||4173);
const origin='http://127.0.0.1:'+port;

export default defineConfig({
  testDir:'./tests',
  testMatch:['smoke.spec.ts','report.spec.ts'],
  use:{
    baseURL:origin,
    channel:process.env.PLAYWRIGHT_CHANNEL||undefined,
    launchOptions:{args:['--disable-gpu']},
  },
  webServer:{
    command:'node node_modules/vite/bin/vite.js build --outDir node_modules/.playwright-dist && node node_modules/vite/bin/vite.js preview --outDir node_modules/.playwright-dist --host 127.0.0.1 --port '+port+' --strictPort',
    url:origin+'/revisao/',
    timeout:120000,
    env:{VITE_SUPABASE_URL:'http://127.0.0.1:54399',VITE_SUPABASE_PUBLISHABLE_KEY:'local-synthetic-key'},
  },
});
