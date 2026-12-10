# Resultados e pendências

| Verificação | Evidência local |
| --- | --- |
| Importação Microdata | 4 PDFs, 16 páginas, 31 códigos distintos, 1.319,50 m, 2 metragens zero e 29 positivas. Comparação completa dos campos do JSON aprovada. |
| Commit e reimportação A/B | Em PostgreSQL WASM com objetos Storage simulados, o primeiro lote gravou 31 peças e o segundo encontrou 31 iguais, 0 novas e 0 revisões extras. |
| Segurança SQL | Acesso anônimo e perfil com troca pendente rejeitados. Revisor não lê staging ou auditoria e não altera o próprio perfil pelo SQL. |
| Operação | Início com zero previsto, repetição idempotente, reaproveitamento indevido de UUID rejeitado, pausa com detalhe obrigatório, retomada, conclusão com classificação e agregação verificadas. A segunda tentativa de início foi sequencial. |
| Build | TypeScript estrito e build com base /revisao/ verificados. Aviso de tamanho para o Excel e o worker PDF, carregados sob demanda. |

Playwright no Edge passou no smoke test de login, logotipo e recarga de rota nas larguras 360, 768, 1024, 1440 e 1920 px. A sessão era sintética.

Em 12 leituras locais dos quatro PDFs no Node 24, a primeira levou 538 ms. Nas 11 leituras seguintes, P50 foi 171 ms, e P95 e P99 foram 186 ms pelo método de posto mais próximo. A medição inclui leitura dos arquivos e parsing. A amostra é pequena e não inclui upload, Supabase ou navegador.

O ambiente de teste do banco simula Auth, Storage e Realtime. A duração do teste no host mede execução local da suíte, sem representar latência P95 em homologação. PDFs, JSON de referência e especificação ficam ignorados pelo Git.

## Itens ainda necessários antes do aceite

- Verificar integração, permissões de serviço, sessão, primeiro acesso, troca de senha e assinaturas em projeto Supabase isolado. Completar gestão de usuários, inclusive reset, revogação, edição e desativação segura, além dos controles de taxa da Edge Function.
- Completar verificação de origem de PDF no servidor, prévia editável, comparação e resolução de conflitos, gerenciamento de lotes interrompidos e limpeza de órfãos, conferência visual dos fios e testes de entrada PDF adversa.
- Completar telas e fluxos administrativos de correção de peça, OP e revisão, reabertura e cancelamento, edição de configurações e acesso ao original. Os RPCs de arquivamento e ajustes limitados ainda precisam de cobertura usando o Supabase real.
- Completar filtros multidimensionais, notificações PCP, recuperação de rascunho, histórico com snapshots e indicadores segmentados. A interface atual apresenta totais, séries tabulares, espera por motivo, uma planilha de produção e impressão pela plataforma.
- Executar concorrência multissessão no banco e com 10 terminais, desempenho com 100 mil peças e 100 mil revisões, testes de rede e reconexão, segurança Storage/Realtime com Supabase Advisors, homologação visual e acessibilidade, scanner físico e restauração de backup.
