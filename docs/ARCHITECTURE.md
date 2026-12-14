# Arquitetura e regras implementadas

O frontend estático usa React, TypeScript estrito e Vite com base /revisao/. O React Router gerencia as rotas por fragmento. O TanStack Query guarda dados por sessão e filtros. O Zod valida a consulta de código e o Recharts exibe a produção e o Pareto. O logotipo fornecido, as fontes locais e os tokens de estilo lidos do checkout Kanban dão identidade visual ao sistema. PDF.js usa worker servido pela própria aplicação. Os gráficos, relatórios operacionais e Excel são carregados quando solicitados.

## Banco de dados

1. **20261210000100_schema.sql** cria as entidades, índices únicos condicionais, segmentos, pausas e tabelas privadas.
2. **20261210000200_operations.sql** estabelece as políticas por perfil, os recibos de idempotência, a consulta por código e as transições.
3. **20261210000300_import_and_read_models.sql** configura bucket privado, staging, confirmação de lote, solicitações PCP, quadro paginado e agregações de produção.
4. **20261210000400_administration.sql** cria cadastros de referência e publica invalidação sem payload em canal Realtime privado.
5. **20261210000500_integrity.sql** verifica intervalos ao confirmar a transação e introduz arquivamento administrativo com auditoria.
6. **20261210000600_user_lifecycle.sql** revoga sessões, impede desativar o último admin e limita requisições administrativas por perfil.
7. **20261210000700_review_and_reporting.sql** compara fichas, corrige cadastros com versão otimista, agrupa indicadores e edita configurações sob auditoria.
8. **20261210000800_import_integrity.sql** exige atestado do original antes do estágio.
9. **20261210000900_history.sql** consulta o histórico por perfil e participação, com períodos locais, filtros e cursor estável.
10. **20261210001000_dashboard_rollup.sql** mantém agregados diários de conclusão na transação que altera o resultado oficial.
11. **20261210001100_timing_corrections.sql** corrige horários e recursos em revisão concluída, valida continuidade e ocupação e preserva a troca de valores na auditoria.
12. **20261210001200_operational_recovery.sql** recupera e cancela lotes pendentes e fornece o aviso de resolução PCP para quem solicitou.
13. **20261210001300_import_conflict_review.sql** vincula a resolução auditada de divergências à ficha original do lote.
14. **20261210001400_board_filters.sql** fornece paginação por cursor, projeção por estado, filtros e alertas de idade no quadro.
15. **20261210001500_reference_editing.sql** edita revisadeiras e motivos com auditoria e preserva as regras dos registros ativos.
16. **20261210001600_traceability_and_realtime.sql** fornece o relatório de origem e separa os eventos de inventário e solicitações PCP.
17. **20261210001700_verified_import_and_orphan_cleanup.sql** vincula o staging à extração Deno, audita correções e arbitra staging e limpeza pela mesma trava de lote.
18. **20261210001800_searchable_filters.sql** oferece sugestões autorizadas, filtros múltiplos e inventário por dimensão e idade.

O fluxo operacional usa trava da peça antes da revisão. Início e retomada travam perfil e revisadeira, nesta ordem. Índices únicos restringem peça em aberto, revisadeira e revisor em execução e resultado oficial. Importação e PCP compartilham trava por código. O commit de lote percorre os códigos ordenados. O recibo e a operação são persistidos na mesma transação.

Os RPCs públicos com SECURITY DEFINER têm execução restrita a authenticated ou a service_role, conforme o contrato. A verificação operacional consulta perfil e sessão correntes para bloquear contas inativas, sessões revogadas e troca obrigatória. A mutação direta pelas credenciais do cliente é revogada para as tabelas operacionais. O catálogo de funções e permissões precisa ser revisto em homologação no Supabase real.

O resultado oficial é atribuído pela conclusão dentro de datas locais convertidas para um intervalo UTC semiaberto. Metragem prevista zero gera alerta. A finalização exige metragem positiva e qualidade explícita. Segunda qualidade contabiliza toda a metragem realizada. Pausas contam espera da peça. OP oficial permanece separada do código de barras.

## Importação

Até 10 arquivos de 25 MiB e 100 páginas por arquivo, com até 1.000 fichas por lote. O navegador calcula SHA-256 e monta a prévia. A função verify-import baixa o original do bucket privado, confere tipo, tamanho, assinatura e hash e reexecuta o parser no Deno. O staging confere página, posição e campos da prévia. Pontos, fios e diagnósticos vêm da extração do servidor. Correções manuais nos campos permitidos são auditadas com os valores anteriores e a justificativa. Um código de barras válido extraído da ficha permanece fixo na prévia.

Um administrador pode consultar e remover, um por vez, PDFs sem vínculo com registros de importação após sete dias. A reserva de limpeza e o staging usam a mesma trava por lote. A reserva bloqueia uma nova vinculação e o reaproveitamento daquele caminho. Os bytes são removidos pela API de Storage. A auditoria confirma a ausência do objeto e permite retomar uma remoção interrompida. A referência de qualquer lote, inclusive cancelado, protege o original.
