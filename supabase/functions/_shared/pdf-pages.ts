// Every page's visible box and rotation, read with pdf-lib so compressed PDFs (object streams,
// as Word and most tools save) are counted correctly; a text search for "/Type /Page" found one
// page in a 5-page uploaded report and put the signature on page 1.
import { PDFDocument } from 'npm:pdf-lib@1.17.1';
import type { PageBox } from './sign-spot.ts';

export async function pdfPages(pdf: Uint8Array): Promise<PageBox[]> {
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(pdf, { ignoreEncryption: true, updateMetadata: false });
  } catch {
    throw new Error('The PDF could not be read. Save it again as PDF and upload it.');
  }
  return doc.getPages().map((page) => {
    const box = page.getCropBox();
    return { x: box.x, y: box.y, width: box.width, height: box.height, rotation: page.getRotation().angle };
  });
}
