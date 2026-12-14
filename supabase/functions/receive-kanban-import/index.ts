import { createClient } from 'npm:@supabase/supabase-js@2.95.3';
import { extractOriginal } from '../_shared/extract-original.ts';
import { mapOriginal,validItem } from '../_shared/review-mapping.ts';
import type { Item } from '../_shared/review-mapping.ts';
import { bytes,digest,maxManifestBytes,maxPdfBytes,sourceProject,uuidPattern,validPdf,verify } from '../_shared/review-wire.ts';

const maxBody=maxPdfBytes+maxManifestBytes+32768;
const reply=(status:number,body:unknown)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});

async function readForm(request: Request) {
  const contentType=request.headers.get('content-type')??'';
  if (!contentType.startsWith('multipart/form-data;') || !request.body) return null;
  if (Number(request.headers.get('content-length'))>maxBody) return null;
  const reader=request.body.getReader();
  const parts:Uint8Array<ArrayBuffer>[]=[];
  let total=0;
  try {
    for (;;) {
      const {done,value}=await reader.read();
      if (done) break;
      total+=value.byteLength;
      if (total>maxBody) { await reader.cancel(); return null; }
      parts.push(value);
    }
  } finally { reader.releaseLock(); }
  return new Response(new Blob(parts),{headers:{'Content-Type':contentType}}).formData();
}

Deno.serve(async request=>{
  if (request.method!=='POST') return reply(405,{error:'METHOD'});
  const header=(name:string)=>request.headers.get('x-review-'+name)??'';
  const sig={keyId:header('key'),eventId:header('event'),timestamp:header('time'),nonce:header('nonce'),
    manifestHash:header('manifest'),pdfHash:header('pdf')};
  let secrets:Record<string,string>;
  try { secrets=JSON.parse(Deno.env.get('KANBAN_HMAC_KEYS')??'{}'); } catch { return reply(503,{error:'CONFIG'}); }
  const secret=secrets&&Object.hasOwn(secrets,sig.keyId)?secrets[sig.keyId]:'';
  if (!/^[a-f0-9]{64}$/.test(secret) || !await verify(sig,secret,header('signature'))) return reply(401,{error:'AUTH'});
  let form:FormData|null;
  try { form=await readForm(request); } catch { return reply(400,{error:'BODY'}); }
  if (!form) return reply(413,{error:'BODY_LIMIT'});
  const raw=form.get('manifest'),pdf=form.get('pdf');
  if (typeof raw!=='string' || bytes(raw).byteLength>maxManifestBytes || !(pdf instanceof File) || pdf.type!=='application/pdf')
    return reply(400,{error:'BODY'});
  if (await digest(bytes(raw))!==sig.manifestHash) return reply(400,{error:'MANIFEST_HASH'});
  let manifest;
  try { manifest=JSON.parse(raw); } catch { return reply(400,{error:'SCHEMA'}); }
  const items:Item[]=manifest?.items;
  const filename=manifest?.file?.name;
  const size=manifest?.file?.size_bytes;
  if (manifest?.schema_version!==1 || manifest.source_project!==sourceProject || manifest.event_id!==sig.eventId ||
      !uuidPattern.test(manifest.source_import_id) || !uuidPattern.test(manifest.source_actor_id) ||
      !['backfill','live_import'].includes(manifest.source_kind) || manifest.file?.sha256!==sig.pdfHash ||
      (size!=null && (!Number.isInteger(size)||size!==pdf.size)) ||
      typeof filename!=='string' || filename.trim().length<1 || filename.length>250 ||
      !Array.isArray(items) || items.length<1 || items.length>1000 || !items.every(validItem) ||
      new Set(items.map(item=>item.source_order_id)).size!==items.length ||
      new Set(items.map(item=>`${item.source_page}/${item.source_region}`)).size!==items.length)
    return reply(400,{error:'SCHEMA'});
  const buffer=await pdf.arrayBuffer();
  if (!await validPdf(buffer,sig.pdfHash)) return reply(422,{error:'PDF_HASH_OR_FORMAT'});
  const db=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,{auth:{persistSession:false,autoRefreshToken:false}});
  const started=await db.rpc('receive_kanban_begin',{p_manifest:manifest,p_hash:sig.manifestHash,p_nonce:sig.nonce,p_sent_at:sig.timestamp});
  if (started.error) return reply(503,{error:'RECEIPT'});
  if (started.data?.error) return reply(409,{error:started.data.error});
  if (started.data?.receipt) return reply(200,started.data.receipt);
  let extraction;
  try { extraction=await extractOriginal(new Uint8Array(buffer.slice(0))); } catch { return reply(422,{error:'PDF_EXTRACTION'}); }
  const {accepted,scope}=mapOriginal(extraction,items,filename);
  {
    const path=`${sig.eventId}/${sig.pdfHash}.pdf`;
    const bucket=db.storage.from('microdata-pdfs');
    const stored=await bucket.upload(path,pdf,{contentType:'application/pdf',upsert:false});
    if (stored.error) {
      const existing=await bucket.download(path);
      if (existing.error || !existing.data || !await validPdf(await existing.data.arrayBuffer(),sig.pdfHash))
        return reply(503,{error:'PDF_STORAGE'});
    }
  }
  const committed=await db.rpc('receive_kanban_commit',{p_manifest:manifest,p_hash:sig.manifestHash,
    p_file:{name:filename,sha256:sig.pdfHash,page_count:extraction.page_count,pieces:accepted},p_scope:scope});
  if (committed.error) return reply(503,{error:'COMMIT'});
  return reply(200,committed.data);
});
