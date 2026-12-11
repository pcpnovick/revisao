import {z} from 'zod/mini';

const pieceSchema=z.object({
 id:z.string(),
 codigo_barras:z.string(),
 tear:z.string(),
 artigo:z.string(),
 cliente:z.nullish(z.string()),
 cor:z.string(),
 pedido:z.nullish(z.string()),
 ligamento_tear:z.string(),
 descricao_completa:z.string(),
 situacao_microdata:z.string(),
 item:z.string(),
 numero_peca:z.string(),
 metragem_prevista:z.number().check(z.nonnegative()),
});

const inspectionSchema=z.object({
 id:z.string(),
 started_at:z.string(),
 machine_id:z.string(),
 reviewer_id:z.string(),
 pause_reason:z.nullable(z.string()),
 actual_meters:z.nullable(z.number()),
 quality:z.nullable(z.boolean()),
});

export const scanSchema=z.object({
 found:z.boolean(),
 piece:z.optional(pieceSchema),
 status:z.optional(z.enum(['waiting','running','paused','completed','cancelled'])),
 server_time:z.string(),
 reinspection:z.optional(z.boolean()),
 inspection:z.nullish(inspectionSchema),
}).check(z.refine(value=>!value.found||Boolean(value.piece&&value.status)));
export type Scan=z.infer<typeof scanSchema>;
