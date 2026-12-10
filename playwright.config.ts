import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir:'./tests',
  testMatch:'smoke.spec.ts',
  use:{
    baseURL:'http://127.0.0.1:4173',
    channel:process.env.PLAYWRIGHT_CHANNEL||undefined,
    launchOptions:{args:['--disable-gpu']},
  },
  webServer:{
    command:'pnpm exec vite --host 127.0.0.1 --port 4173 --strictPort',
    url:'http://127.0.0.1:4173/revisao/',
    env:{VITE_SUPABASE_URL:'http://127.0.0.1:54399',VITE_SUPABASE_PUBLISHABLE_KEY:'local-synthetic-key'},
  },
});
