# Resultados e pendências da revisão

## Importação, banco e terminal

| Verificação | Resultado |
| --- | --- |
| Importação dos PDFs privados | 4 PDFs, 16 páginas, 31 códigos distintos, 1.319,50 m, 29 metragens positivas e 2 zero. Todos os campos do JSON foram comparados. |
| Reimportação | O primeiro lote gravou 31 peças. A repetição encontrou 31 iguais, 0 novas, 0 conflitos e 0 revisões adicionais. |
| Recuperação e divergências | Staging sem atestado rejeitado. A confirmação de ficha divergente preservou o registro existente. A correção com justificativa atualizou a origem e manteve o snapshot do apontamento. |
| Casos sintéticos | Rolo urdume preenchido, zeros à esquerda, código ausente, decimal negativo, fichas ausentes, limite de páginas, PDF corrompido e duas linhas de trama com sequência repetida. |
| Conferência visual dos fios | As 31 tabelas de urdume e trama foram renderizadas localmente. A contagem visual conferiu com o parser em 37 linhas de urdume e 69 de trama. |
| RLS e sessões | Acesso anônimo bloqueado. Perfil com troca pendente ou sessão revogada bloqueado. Revisor não lê staging e auditoria, não altera o perfil diretamente e não chama a função de gestão administrativa. Último administrador protegido. |
| Regras de tempo e qualidade | 45 min decorridos, 10 min de pausa, 35 min líquidos e 171,4286 m/h. A correção contínua levou o mesmo resultado a 200 m/h e o banco rejeitou intervalos com lacuna. O conjunto de 10 peças e 1.000 m reconciliou 20% de peças e 15% de metros de segunda qualidade. |
| Concorrência em PostgreSQL nativo | Sete cenários aprovados com conexões independentes. Mesma peça, mesma máquina, mesmo revisor, recibo idempotente simultâneo, pausa vs. conclusão, retomada vs. início, e dois commits de importação concorrendo com o PCP. Nenhum intervalo aberto ficou órfão. A tomada após fim de turno foi aprovada. A tomada por outro revisor após mudança de prioridade foi rejeitada. |
| Restauração física local | Cópia de cluster sintético restaurada em outra porta. Contagens de peças, revisões, auditoria e recibos e os agregados diários conferiram. |
| Playwright no Edge | 3 cenários aprovados. Login e rota recarregada nas cinco larguras. Terminal por teclado, pausa, retomada, conclusão e recuperação offline. Downloads sintéticos de Excel e impressão PDF em indicadores e rastreabilidade. |
| Auditoria npm | Lockfile final com 0 alertas críticos, 0 altos e 2 moderados em minimatch, transitivo da variante Node da biblioteca de Excel. O frontend usa a variante de navegador. |
| Extração Deno | O servidor reextraiu as quatro amostras privadas e conferiu os campos com o JSON. O teste SQL rejeitou prévia divergente sem justificativa e verificou que uma correção permitida conserva os pontos extraídos no servidor. |
| Limpeza e filtros | SQL confirmou a proteção de originais vinculados e recentes, a reserva persistente, a retomada e a auditoria. Em PostgreSQL nativo, staging e reserva de limpeza do mesmo PDF foram mutuamente exclusivos. O Playwright verificou a seleção de vários valores pesquisados, inclusive um valor com vírgula, e a confirmação explícita da exclusão sintética. |

Os testes locais simulam os serviços de autenticação, storage e realtime. As Edge Functions e a vinculação do projeto GitHub Pages precisam de validação real em homologação. Os artefatos privados de importação e os clusters locais são ignorados pelo Git.

## Desempenho local

PostgreSQL 17.5 nativo em Windows, por loopback, 100 mil peças e 100 mil revisões concluídas adicionais, duas linhas de trabalho por resultado e até dez terminais virtuais simultâneos. Os números incluem o cliente Node e a chamada SQL. A ativação do agregado diário reduziu o P95 da consulta principal de dashboard de 30.482,32 para 35,52 ms na primeira rodada comparável. A tabela mostra a rodada seguinte.

| Operação após otimização | N | Primeira (ms) | P50 (ms) | P95 (ms) | P99 (ms) | Meta local comparável |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Código de barras | 100 | 57,50 | 2,73 | 100,87 | 107,04 | P95 abaixo de 300 ms nesta rodada. Na anterior, 307,07 ms. |
| Dashboard principal | 30 | 11,30 | 3,25 | 22,82 | 22,92 | P95 abaixo de 1.500 ms nesta rodada |
| Início + cancelamento, duas RPCs | 50 | 91,03 | 20,45 | 122,95 | 131,29 | P95 abaixo de 500 ms nesta rodada |

O plano de consulta exata do código usou o índice único, quatro buffers e execução de 0,042 ms. A amostra de PDF local sintético abaixo tem nove leituras quentes por tamanho. Memória é o maior crescimento observado em callbacks de página, em relação ao início de cada execução.

| Páginas | Primeira leitura (ms) | P50 (ms) | P95/P99 (ms) | Delta de heap (MiB) | Delta de RSS (MiB) |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 609 | 29,52 | 64,07 | 4,00 | 9,44 |
| 10 | 124 | 101,75 | 220,95 | 3,52 | 4,01 |
| 100 | 506 | 291,02 | 658,99 | 16,13 | 8,41 |

Os números do parser excluem upload e navegador. Os números do banco excluem PostgREST, navegador, rede industrial e tempo de sincronização Realtime. A instrumentação não certifica as metas de ponta a ponta.

## Antes do aceite integral

- Homologar a pilha Supabase com Auth, Storage, Realtime e Edge Functions reais, incluindo criação e redefinição de credenciais, políticas de bucket e canal privado, interrupção de upload, Supabase Advisors e backup do provedor. O projeto oficial está vazio. Branch de homologação nesse projeto exige upgrade. A homologação ficou local por decisão do usuário.
- Validar em campo o scanner, a conferência dos valores de fios pelo PCP, a latência ponta a ponta, a sincronização Realtime até 2 s, a acessibilidade completa e a estabilidade sob rede de produção.
- Se a interrupção ocorrer antes do staging, selecione os PDFs novamente. Lotes persistidos podem ser recuperados ou cancelados. Valide no ambiente Supabase isolado os limites da extração Deno e a remoção de um objeto sintético pela API de Storage.
- No piloto, valide a pesquisa dos seletores e os agrupamentos de inventário com os cadastros reais. O quadro e o histórico têm filtros e cursor. O aviso PCP usa a solicitação do próprio usuário. O PDF usa impressão do navegador com cabeçalho e numeração.
- Preparar a publicação oficial somente após aprovação da homologação, do ambiente e dos controles operacionais da empresa.
