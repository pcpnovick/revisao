# Arquitetura e regras implementadas

O frontend estático usa React, TypeScript estrito e Vite com base /revisao/. As rotas por fragmento permitem recarregar um endereço interno no GitHub Pages. O logotipo fornecido e os tokens de estilo lidos do checkout Kanban dão identidade visual ao sistema. PDF.js usa worker servido pela própria aplicação. O Excel é carregado quando solicitado.

## Banco de dados

1. **20261210000100_schema.sql** cria as entidades, índices únicos condicionais, segmentos, pausas e tabelas privadas.
2. **20261210000200_operations.sql** estabelece as políticas por perfil, os recibos de idempotência, a consulta por código e as transições.
3. **20261210000300_import_and_read_models.sql** configura bucket privado, staging, confirmação de lote, solicitações PCP, quadro paginado e agregações de produção.
4. **20261210000400_administration.sql** cria cadastros de referência e publica invalidação sem payload em canal Realtime privado.
5. **20261210000500_integrity.sql** verifica intervalos ao confirmar a transação e introduz arquivamento administrativo com auditoria.

O fluxo operacional usa trava da peça antes da revisão. Início e retomada travam perfil e revisadeira, nesta ordem. Índices únicos restringem peça em aberto, revisadeira e revisor em execução e resultado oficial. Importação e PCP compartilham trava por código. O commit de lote percorre os códigos ordenados. O recibo e a operação são persistidos na mesma transação.

Os RPCs públicos com SECURITY DEFINER têm execução restrita à função authenticated e verificam o perfil efetivo. A função interna de autorização consulta o perfil corrente para bloquear contas inativas ou com troca obrigatória. A mutação direta pelas credenciais do cliente é revogada para as tabelas operacionais. O catálogo de funções e permissões precisa ser revisto em homologação no Supabase real.

O resultado oficial é atribuído pela conclusão dentro de datas locais convertidas para um intervalo UTC semiaberto. Metragem prevista zero gera alerta. A finalização exige metragem positiva e qualidade explícita. Segunda qualidade contabiliza toda a metragem realizada. Pausas contam espera da peça. OP oficial permanece separada do código de barras.

## Importação

Até 10 arquivos de 25 MiB e 100 páginas por arquivo, com até 1.000 fichas por lote. O parser preserva identificadores, espaços internos, linhas de fios e pontos do PDF. O navegador calcula SHA-256, valida a assinatura e coloca o PDF no bucket privado. A confirmação valida o conteúdo normalizado no servidor e mantém divergências sem alteração de cadastro. A assinatura e o hash ainda precisam ser verificados também do lado do servidor para atestar a origem contra alteração do cliente.
