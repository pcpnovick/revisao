import { decimal } from './microdata.ts';
import type { extractOriginal } from './extract-original.ts';
import { uuidPattern } from './review-wire.ts';

type Fields = Record<string,string|number|null>;
type Correction={before:string|number|null;after:string|number|null;reason:string};
export type Item = { source_order_id:string; codigo_barras:string; source_page:number; source_region:number; confirmed_fields:Fields;
  corrections?:Record<string,Correction> };
const fields = ['tear','artigo','situacao_microdata','cor','batidas','descricao_artigo','descricao_cor',
  'metragem_prevista','rolo_urdume','item','numero_peca','ligamento_tear','pedido','cliente','data_impressao'];

export function validItem(item:Item) {
  return item && uuidPattern.test(item.source_order_id) && /^\d{15}$/.test(item.codigo_barras) &&
    Number.isInteger(item.source_page) && item.source_page>=1 && item.source_page<=100 &&
    Number.isInteger(item.source_region) && item.source_region>=1 && item.source_region<=1000 &&
    item.confirmed_fields && Object.keys(item.confirmed_fields).length===fields.length && fields.every(field=>{
      const value=item.confirmed_fields[field];
      if (field==='metragem_prevista') return typeof value==='number' && Number.isFinite(value) && value>=0;
      return value===null || (typeof value==='string' && value.length<=1000);
    });
}

function fieldValue(field:string,value:string|number|null) {
  const clean=typeof value==='string'?value.replace(/\s+/g,' ').trim():value;
  if (field==='descricao_cor') return typeof clean==='string'?clean.replace(/^PADRONAGEM\s*/i,''):clean??'';
  if (field==='batidas' && typeof clean==='string') return decimal(clean);
  return clean==='' && (field==='rolo_urdume'||field==='data_impressao')?null:clean;
}

function correctionValue(field:string,value:string|number|null) {
  if (field==='batidas' || field==='metragem_prevista') {
    return typeof value==='number' && value>=0 && value<=(field==='batidas'?9999999.999:99999999999.999) &&
      /^\d+(?:\.\d{1,3})?$/.test(String(value));
  }
  if (field==='data_impressao') return false;
  if (['descricao_cor','rolo_urdume','pedido','cliente'].includes(field)) return value===null||typeof value==='string';
  return typeof value==='string' && Boolean(value);
}


export function mapOriginal(extraction:Awaited<ReturnType<typeof extractOriginal>>,items:Item[],filename:string) {
  const located=new Map(extraction.pieces.map(row=>[`${row.normalized.pagina_origem}/${row.normalized.posicao_na_pagina}`,row]));
  const accepted:(Omit<Awaited<ReturnType<typeof extractOriginal>>['pieces'][number],'normalized'> &
    {normalized:Fields;corrections:Record<string,Correction>;selected:boolean})[]=[];
  const scope=items.map(item=>{
    const base={source_order_id:item.source_order_id,codigo_barras:item.codigo_barras,source_page:item.source_page,source_region:item.source_region};
    const row=located.get(`${item.source_page}/${item.source_region}`);
    if (!row || row.normalized.codigo_barras!==item.codigo_barras) return {...base,outcome:'pending',reason:'CODE_NOT_ATTESTED'};
    if (row.issues.some(issue=>issue.severity==='error')) return {...base,outcome:'pending',reason:'PDF_FIELDS_INVALID'};
    const expected=row.normalized as unknown as Fields;
    const mismatch=fields.filter(field=>fieldValue(field,item.confirmed_fields[field])!==fieldValue(field,expected[field]));
    const normalized={...row.normalized,arquivo_origem:filename} as unknown as Fields;
    const evidence:Record<string,Correction>={};
    for (const field of mismatch) {
      const correction=item.corrections?.[field];
      const before=fieldValue(field,expected[field]),after=fieldValue(field,item.confirmed_fields[field]);
      if (!correction || typeof correction.reason!=='string' || !correction.reason.trim() || correction.reason.length>500 ||
        fieldValue(field,correction.before)!==before || fieldValue(field,correction.after)!==after || !correctionValue(field,after))
        return {...base,outcome:'pending',reason:`CANONICAL_MISMATCH:${mismatch.join(',')}`};
      normalized[field]=after;
      evidence[field]={before,after,reason:correction.reason.trim()};
    }
    normalized.descricao_completa=[normalized.descricao_artigo,normalized.descricao_cor].filter(Boolean).join(' ');
    accepted.push({...row,normalized,corrections:evidence,selected:true});
    return base;
  });

  return {accepted,scope};
}
