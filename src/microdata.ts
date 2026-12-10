export const parserVersion = 'microdata-v1';
export const limits = { pages: 100, bytes: 25 * 1024 ** 2, files: 10, pieces: 1000 };

export function decimal(value: string): number | null {
  const text = value.trim();
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,3})?$/.test(text)) return null;
  const number = Number(text.replaceAll('.', '').replace(',', '.'));
  return Number.isFinite(number) && number < 1e11 ? number : null;
}

interface Point { x: number; y: number; text: string }
interface Page {
  getViewport(options: {scale: number}): {transform: number[]};
  getTextContent(): Promise<{items: unknown[]}>;
  cleanup(): boolean;
}
interface Pdf { numPages: number; getPage(number: number): Promise<Page> }

export async function parsePdf(pdf: Pdf, name: string, progress = (_page: number, _total: number) => {}) {
  if (pdf.numPages > limits.pages) throw new Error('PDF excede 100 páginas.');
  const pieces: ReturnType<typeof parsePage> = [];
  for (let pageNo = 1; pageNo <= pdf.numPages; pageNo++) {
    const page = await pdf.getPage(pageNo);
    const [a,b,c,d,e,f] = page.getViewport({scale:1}).transform;
    const content = await page.getTextContent();
    const points = content.items.flatMap(item => {
      if (!item || typeof item !== 'object' || !('str' in item) || typeof item.str !== 'string' ||
          !item.str.trim() || !('transform' in item) || !Array.isArray(item.transform)) return [];
      const [, , , , x, y] = item.transform as number[];
      return [{ x: a*x+c*y+e, y: b*x+d*y+f, text: item.str.trim() }];
    });
    pieces.push(...parsePage(points, name, pageNo));
    page.cleanup();
    progress(pageNo, pdf.numPages);
  }
  if (!pieces.length) throw new Error('Nenhuma ficha Microdata legível encontrada.');
  return pieces;
}

function parsePage(points: Point[], name: string, page: number) {
  const anchors = points.filter(p=>/^ORDEM DE PRODUÇÃO$/i.test(p.text)).sort((a,b)=>a.y-b.y);
  return anchors.map((anchor,index)=>{
    const block = points.filter(p=>p.y>=anchor.y-5 && p.y<(anchors[index+1]?.y ?? Infinity)-5);
    const headers = block.filter(p=>['TEAR','ARTIGO','SIT.','COR','BATIDAS'].includes(p.text));
    const left = headers.find(p=>p.text==='TEAR');
    const right = headers.find(p=>p.text==='COR');
    const scale = left && right ? (right.x-left.x)/204 : 1;
    const origin = left ? left.x-32*scale : anchor.x-120*scale;
    const relative = block.map(p=>({text:p.text,x:(p.x-origin)/scale,y:(p.y-anchor.y)/scale}));
    const select = (min:number,max:number,top:number,bottom:number) => relative.filter(p=>p.x>=min&&p.x<max&&p.y>=top&&p.y<=bottom);
    const join = (items:Point[]) => items.sort((a,b)=>a.x-b.x).map(p=>p.text).join(' ');
    const field = (min:number,max:number,top:number,bottom:number) => join(select(min,max,top,bottom));
    const printed = relative.find(p=>p.x>510&&/^\d{2}\/\d{2}\/\d{4}$/.test(p.text));
    const codigo_barras = field(388,595,23,47);
    const descricao_artigo = field(0,231,43,61);
    const descricao_cor = field(231,590,43,61);
    const item = field(206,236,76,89);
    const numero_peca = field(243,285,76,89);
    const normalized = {
      codigo_barras, tear:field(0,75,26,42), artigo:field(75,145,26,42),
      situacao_microdata:field(145,211,26,42), cor:field(211,290,26,42),
      batidas:decimal(field(290,385,26,42)), descricao_artigo, descricao_cor,
      descricao_completa:[descricao_artigo,descricao_cor].filter(Boolean).join(' '),
      metragem_prevista:decimal(field(65,135,72,88)), rolo_urdume:field(135,201,76,89)||null,
      item, numero_peca, ligamento_tear:field(285,386,75,91), pedido:field(413,595,62,74),
      cliente:field(413,600,75,91), arquivo_origem:name, pagina_origem:page,
      posicao_na_pagina:index+1, data_impressao:printed?.text.split('/').reverse().join('-')??null,
    };
    const issues = [];
    for (const key of ['tear','artigo','situacao_microdata','cor','descricao_artigo','item','numero_peca','ligamento_tear','batidas','metragem_prevista'] as const) {
      if (normalized[key]===null || normalized[key]==='') issues.push({field:key,severity:'error',message:'Campo obrigatório ausente ou inválido.'});
    }
    if (!/^\d{15}$/.test(codigo_barras)) issues.push({field:'codigo_barras',severity:'error',message:'Código impresso ausente ou fora do padrão.'});
    if (normalized.metragem_prevista===0) issues.push({field:'metragem_prevista',severity:'warning',message:'Metragem prevista igual a zero.'});
    if (/^\d{15}$/.test(codigo_barras) && !codigo_barras.endsWith(item.padStart(3,'0')+numero_peca.padStart(3,'0'))) {
      issues.push({field:'codigo_barras',severity:'warning',message:'Sufixo do código difere do item e da peça.'});
    }
    const warp = relative.find(p=>/INFORMAÇÕES DE URDUME/.test(p.text));
    const weft = relative.find(p=>/INFORMAÇÕES DE TRAMA/.test(p.text));
    const weaving = relative.find(p=>/^TECELAGEM:/.test(p.text));
    const yarns = (['warp','weft'] as const).flatMap(kind=>{
      const from = kind==='warp'?warp:weft;
      const to = kind==='warp'?weft:weaving;
      if (!from || !to) return [];
      return select(33,74,from.y+11,to.y-3).filter(p=>/^\d+$/.test(p.text)).sort((a,b)=>a.y-b.y).map((p,i)=>({
        kind, position:i+1, fio:p.text, descricao:field(74,kind==='warp'?295:420,p.y-3,p.y+3),
        sequence:kind==='weft'?field(0,33,p.y-3,p.y+3)||null:null,
        lote:field(kind==='warp'?295:475,595,p.y-3,p.y+3)||null,
        quantidade:kind==='weft'?decimal(field(420,475,p.y-3,p.y+3)):null,
      }));
    });
    return {normalized, issues, raw:block, yarns, version:parserVersion};
  });
}
