# Recepção de OPs do Kanban V1.1

O receptor técnico valida HMAC, nonce, timestamp e hashes. Só após autenticação e verificação dos bytes, reserva um recibo por evento e extrai o PDF com o parser já empregado na importação manual. O mapa limita a origem às fichas confirmadas pelo Kanban. Código divergente ou correção sem evidência resultam em pendência explícita. A validação preserva os fios extraídos, a posição e as regras de cadastros existentes.

O lote técnico usa o ID do evento como ID de destino e `source_system='kanban'`. O UUID humano do Kanban é metadado de origem. Os núcleos internos de staging e commit recebem o contexto explícito, com ator humano nas entradas manuais e origem técnica nas entradas de serviço. A resolução de solicitações PCP continua no commit de peças. Recibo, peças, fios, itens e auditoria ficam na mesma transação. A cópia do PDF precede essa transação e fica em bucket privado, com proteção contra limpeza de órfãos.

## Instalação isolada

Aplicar nesta ordem `20261215000100_import_actor_context.sql`, `20261215000200_kanban_import_receipts.sql` e `20261215000300_protect_integration_pdfs.sql`. Publicar `receive-kanban-import` com os módulos `_shared`. Configurar `KANBAN_HMAC_KEYS` via Secrets. O gateway JWT fica desligado nessa função técnica, que valida HMAC antes de qualquer efeito. Manter os wrappers humanos ativos e conferir RLS, acesso ao bucket, importação manual e histórico. Consultar o runbook do Kanban para Cron, ativação coordenada e rollback.

## Testes

`pnpm test` preserva a cobertura de migrations e regras manuais. A suíte também verifica isolamento das RPCs técnicas, nonce replay, troca de hash, recibo idempotente e auditoria. O teste de regressão com os quatro PDFs precisa dos caminhos privados `TEST_KANBAN_REPO` e `TEST_INTEGRATION_PDFS` para rodar `node --experimental-strip-types --test tests/kanban-integration.test.mjs`. Ele executa os parsers, mapeamento e transações nos bancos PGlite separados. A homologação final exige duas pilhas reais Supabase e testes de Edge, Storage, Auth, Realtime, Cron, concorrência e rede.

### Benchmark SQL da Revisão

`node tests/benchmark-review.mjs` mede a V1 e a V1.1 na mesma base PGlite com 100 mil peças sintéticas e 10 mil revisões concluídas. Cada versão executa 15 ciclos de aquecimento e 100 ciclos medidos por operação. O ensaio usa um terminal e desfaz cada transação de apontamento após a medição. A ordem fixa V1 → V1.1 pode favorecer a segunda execução pelo aquecimento do processo.

| RPC | P50 V1 → V1.1 | P95 V1 → V1.1 | P99 V1 → V1.1 |
| --- | ---: | ---: | ---: |
| Busca por código de barras | 0,60 → 0,55 ms | 1,07 → 0,89 ms | 1,50 → 1,09 ms |
| Início da revisão | 1,64 → 1,70 ms | 2,56 → 2,57 ms | 3,12 → 3,04 ms |
| Dashboard de produção, 30 dias | 0,91 → 0,85 ms | 1,55 → 1,29 ms | 1,86 → 1,89 ms |

São medições da camada SQL. A medição de ponta a ponta inclui navegador, Auth, Realtime, rede e dez terminais simultâneos e permanece pendente nas pilhas reais.

## Arquivos da Revisão

- Interface: `src/main.tsx`.
- Migrations: `supabase/migrations/20261215000100_import_actor_context.sql`, `20261215000200_kanban_import_receipts.sql`, `20261215000300_protect_integration_pdfs.sql`.
- Edge: `supabase/config.toml`, `supabase/functions/receive-kanban-import/index.ts`, `supabase/functions/_shared/review-mapping.ts`, `supabase/functions/_shared/review-wire.ts`.
- Testes: `tests/database.test.mjs`, `tests/kanban-integration.test.mjs`, `tests/report.spec.ts`, `tests/benchmark-review.mjs`.
- Operação: `INTEGRACAO_KANBAN.md`.
