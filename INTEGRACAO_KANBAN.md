# Recepção de OPs do Kanban V1.1

O receptor técnico valida HMAC, nonce, timestamp e hashes. Só após autenticação e verificação dos bytes, reserva um recibo por evento e extrai o PDF com o parser já empregado na importação manual. O mapa limita a origem às fichas confirmadas pelo Kanban. Código divergente ou correção sem evidência resultam em pendência explícita. A validação preserva os fios extraídos, a posição e as regras de cadastros existentes.

O lote técnico usa o ID do evento como ID de destino e `source_system='kanban'`. O UUID humano do Kanban é metadado de origem. Os núcleos internos de staging e commit recebem o contexto explícito, com ator humano nas entradas manuais e origem técnica nas entradas de serviço. A resolução de solicitações PCP continua no commit de peças. Recibo, peças, fios, itens e auditoria ficam na mesma transação. A cópia do PDF precede essa transação e fica em bucket privado, com proteção contra limpeza de órfãos.

## Instalação isolada

Aplicar nesta ordem `20261215000100_import_actor_context.sql`, `20261215000200_kanban_import_receipts.sql` e `20261215000300_protect_integration_pdfs.sql`. Publicar `receive-kanban-import` com os módulos `_shared`. Configurar `KANBAN_HMAC_KEYS` via Secrets. O gateway JWT fica desligado nessa função técnica, que valida HMAC antes de qualquer efeito. Manter os wrappers humanos ativos e conferir RLS, acesso ao bucket, importação manual e histórico. Consultar o runbook do Kanban para Cron, ativação coordenada e rollback.

## Testes

`pnpm test` preserva a cobertura de migrations e regras manuais. A suíte também verifica isolamento das RPCs técnicas, nonce replay, troca de hash, recibo idempotente e auditoria. O teste de regressão com os quatro PDFs precisa dos caminhos privados `TEST_KANBAN_REPO` e `TEST_INTEGRATION_PDFS` para rodar `node --experimental-strip-types --test tests/kanban-integration.test.mjs`. Ele executa os parsers, mapeamento e transações nos bancos PGlite separados. A homologação final exige duas pilhas reais Supabase e testes de Edge, Storage, Auth, Realtime, Cron, concorrência e rede.

## Arquivos da Revisão

- Interface: `src/main.tsx`.
- Migrations: `supabase/migrations/20261215000100_import_actor_context.sql`, `20261215000200_kanban_import_receipts.sql`, `20261215000300_protect_integration_pdfs.sql`.
- Edge: `supabase/config.toml`, `supabase/functions/receive-kanban-import/index.ts`, `supabase/functions/_shared/review-mapping.ts`, `supabase/functions/_shared/review-wire.ts`.
- Testes: `tests/database.test.mjs`, `tests/kanban-integration.test.mjs`.
- Operação: `INTEGRACAO_KANBAN.md`.
