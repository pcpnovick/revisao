# ECOSIMPLE Revisão V1.0

Aplicação React/TypeScript para o apontamento industrial de revisão. O estado oficial reside no Supabase. Esta entrega local ainda requer complementação e homologação antes da operação oficial.

## Instalação

Use Node 24 e pnpm 11.25.0. Em ambiente local, instale Docker e Supabase CLI para executar a pilha completa.

```sh
pnpm install --frozen-lockfile
supabase start
supabase migration up --local
pnpm dev
```

Copie o arquivo .env.example para .env.local e informe a URL e a chave publicável do Supabase local. Para servir a Edge Function, configure REVISAO_ALLOWED_ORIGINS com a origem real e rode `supabase functions serve users --env-file .env.functions.local`. Use somente origem, sem caminho. Acesse /revisao/.

Para testar importação completa, sirva também `verify-import`, ou use `supabase functions serve --env-file .env.functions.local` para as duas funções. Para rodar no browser de testes, execute `pnpm exec playwright install chromium` e `pnpm exec playwright test`.

```sh
pnpm lint
pnpm test
pnpm build
```

Para os testes privados, coloque os quatro PDFs e o JSON em tests/fixtures/microdata/ e configure TEST_PRIVATE_PDFS=1. No PowerShell, execute `$env:TEST_PRIVATE_PDFS='1'` antes de `pnpm test`.

O teste com PostgreSQL nativo usa um cluster descartável com bind somente em 127.0.0.1. Copie os arquivos `tests/support/postgres-runtime.*` para `.local-postgres/package.json` e `.local-postgres/pnpm-workspace.yaml`, instale com `pnpm --dir .local-postgres install` e execute `node tests/native-postgres.mjs`. Ative `TEST_BENCHMARK=1` para adicionar 100 mil peças e revisões, ou `TEST_RESTORE=1` para copiar e verificar o cluster em outra porta. O benchmark de PDFs sintéticos roda com `node --expose-gc tests/pdf-benchmark.mjs`.

Consulte [arquitetura](docs/ARCHITECTURE.md), [homologação e publicação](docs/DEPLOYMENT.md), [guia operacional](docs/USER_GUIDE.md) e [resultados e pendências](docs/TEST_REPORT.md).
