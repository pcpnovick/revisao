import { defineConfig } from '@playwright/test';

const port=Number(process.env.PLAYWRIGHT_PORT||4173);
const origin='http://127.0.0.1:'+port;

export default defineConfig({
  testDir:'./tests',
  testMatch:'smoke.spec.ts',
  use:{
    baseURL:origin,
    channel:process.env.PLAYWRIGHT_CHANNEL||undefined,
    launchOptions:{args:['--disable-gpu']},
  },
  webServer:{
    command:'pnpm exec vite --host 127.0.0.1 --port '+port+' --strictPort',
    url:origin+'/revisao/',
    env:{VITE_SUPABASE_URL:'http://127.0.0.1:54399',VITE_SUPABASE_PUBLISHABLE_KEY:'local-synthetic-key'},
  },
});
