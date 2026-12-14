import { Buffer } from 'node:buffer';

export function makePdf(pageCount){
 const objects=[];
 objects.push('<< /Type /Catalog /Pages 2 0 R >>');
 objects.push('<< /Type /Pages /Count '+pageCount+' /Kids ['+Array.from({length:pageCount},(_,i)=>4+2*i+' 0 R').join(' ')+'] >>');
 objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
 for(let index=0;index<pageCount;index++){
  const content=[
   [120,804,'ORDEM DE PRODUÇÃO'],[32,785,'TEAR'],[236,785,'COR'],[429,767,String(915000000001001+index)],[27,770,'E00001'],
   [93,770,'00071'],[171,770,'000'],[232,770,'01000'],[312,771,'8,5'],[21,752,'TECIDO SINTETICO'],
   [234,752,'COR TESTE'],[92,724,'54,5'],[203,722,'/'],[219,722,'1'],[239,722,'/'],[255,722,String(index+1)],
   [287,723,'PANAMA 2 x 1'],[427,736,'00000000'],[427,723,'CLIENTE TESTE'],[536,520,'10/12/2026'],
  ].map(([x,y,t])=>'BT /F1 10 Tf 1 0 0 1 '+x+' '+y+' Tm ('+t+') Tj ET\n').join('');
  objects.push('<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 3 0 R >> >> /MediaBox [0 0 595 842] /Contents '+(5+2*index)+' 0 R >>');
  objects.push('<< /Length '+Buffer.byteLength(content,'latin1')+' >>\nstream\n'+content+'endstream');
 }
 let text='%PDF-1.4\n';const offsets=[0];
 for(const [i,object] of objects.entries()){offsets.push(Buffer.byteLength(text,'latin1'));text+=(i+1)+' 0 obj\n'+object+'\nendobj\n';}
 const xref=Buffer.byteLength(text,'latin1');
 text+='xref\n0 '+offsets.length+'\n0000000000 65535 f \n'+offsets.slice(1).map(value=>String(value).padStart(10,'0')+' 00000 n \n').join('');
 text+='trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n';
 return Buffer.from(text,'latin1');
}
