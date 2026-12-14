import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { parsePdf,limits } from './microdata';
GlobalWorkerOptions.workerSrc=worker;
export async function readMicrodata(file:File,progress:(page:number,total:number)=>void,signal:AbortSignal) {
 if(file.size>limits.bytes) throw new Error('Arquivo excede 25 MiB.');
 const buffer=await file.arrayBuffer();
 const header=new TextDecoder().decode(buffer.slice(0,5));
 if(header!=='%PDF-') throw new Error('Assinatura PDF inválida.');
 signal.throwIfAborted();
 const sha256=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',buffer)),n=>n.toString(16).padStart(2,'0')).join('');
 const task=getDocument({data:new Uint8Array(buffer),isEvalSupported:false});
 const abort=()=>void task.destroy().catch(()=>{});
 signal.addEventListener('abort',abort,{once:true});
 try {
  const pdf=await task.promise;
  const pieces=await parsePdf(pdf,file.name,progress);
  return {file,name:file.name,sha256,page_count:pdf.numPages,pieces:pieces.map(piece=>({...piece,correctionReason:'',selected:!piece.issues.some(i=>i.severity==='error')}))};
 } finally { signal.removeEventListener('abort',abort); if(!task.destroyed) await task.destroy(); }
}
