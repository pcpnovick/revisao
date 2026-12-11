import { defineConfig } from 'vite';
export default defineConfig({
 base:'/revisao/',
 server:{fs:{deny:[
  '.env','.env.*','*.{crt,pem}','**/.git/**',
  '**/*.pdf','**/tests/fixtures/microdata/**','**/.local-postgres/**','**/references/**','**/ECOSIMPLE_REVISAO_V1_SPEC.md',
 ]}},
});
