# Banco de dados

O diagrama e a ordem das migrations estão descritos em [Arquitetura](ARCHITECTURE.md). Os fluxos persistem três camadas de informação.

| Camada | Tabelas principais |
| --- | --- |
| Origem e cadastro | imports, import_files, import_items, production_orders, fabric_pieces, piece_yarns |
| Operação | inspections, inspection_segments, inspection_pauses, pcp_requests, pcp_request_events |
| Controle | profiles, machines, pause_reasons, app_settings, audit_logs e estruturas privadas de idempotência, reinspeção e agregação |

O resultado oficial tem índice único condicionado à peça e ao estado. Índices condicionais também protegem a ocupação de máquina e revisor. A sequência de SQL para início e retomada bloqueia peça, revisão quando houver, perfil e máquina. O commit da importação ordena os códigos e usa a mesma trava consultiva da solicitação ao PCP. O identificador de operação, o ator e os dados da requisição identificam a repetição dentro da mesma transação.

A manutenção do resumo diário remove a contribuição do resultado anterior antes de substituir os intervalos. O total é indexado por data de São Paulo. O histórico mantém o snapshot da peça no momento do início e usa cursor composto por data e UUID.

Para auditoria de desempenho, execute os planos e o teste nativo pelo [README](../README.md). Para backup e mudança controlada, siga [Homologação e publicação](DEPLOYMENT.md).
