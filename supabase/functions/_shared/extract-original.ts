import { limits, parsePdf } from './microdata.ts';

// PDF.js constructs a rendering matrix at module initialization. This adapter
// only extracts text, so it does not provide a browser canvas in the Edge runtime.
export async function extractOriginal(bytes: Uint8Array) {
  if (bytes.length > limits.bytes || new TextDecoder().decode(bytes.subarray(0, 5)) !== '%PDF-') {
    throw new Error('PDF inválido.');
  }
  if (!Reflect.has(globalThis, 'DOMMatrix')) {
    Reflect.set(globalThis, 'DOMMatrix', class TextOnlyMatrix {});
  }
  const [pdfjs, worker] = await Promise.all([
    import('npm:pdfjs-dist@5.4.624/legacy/build/pdf.mjs'),
    import('npm:pdfjs-dist@5.4.624/legacy/build/pdf.worker.mjs'),
  ]);
  Reflect.set(globalThis, 'pdfjsWorker', worker);
  const task = pdfjs.getDocument({ data: bytes, isEvalSupported: false, useSystemFonts: false, disableFontFace: true });
  try {
    const pdf = await task.promise;
    const pieces = await parsePdf(pdf, '');
    if (pieces.length > limits.pieces) throw new Error('Limite de fichas excedido.');
    return { page_count: pdf.numPages, pieces };
  } finally {
    await task.destroy();
  }
}
