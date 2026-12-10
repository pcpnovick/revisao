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

```sh
pnpm lint
pnpm test
pnpm build
```

Para os testes privados, coloque os quatro PDFs e o JSON em tests/fixtures/microdata/ e configure TEST_PRIVATE_PDFS=1. No PowerShell, execute `$env:TEST_PRIVATE_PDFS='1'` antes de `pnpm test`.

Consulte [arquitetura](docs/ARCHITECTURE.md), [homologação e publicação](docs/DEPLOYMENT.md), [guia operacional](docs/USER_GUIDE.md) e [resultados e pendências](docs/TEST_REPORT.md).
