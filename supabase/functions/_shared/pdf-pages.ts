// Every page's visible box and rotation, read with pdf-lib so compressed PDFs (object streams,
// as Word and most tools save) are counted correctly; a text search for "/Type /Page" found one
// page in a 5-page uploaded report and put the signature on page 1.
import { degrees, PDFDocument, rgb, StandardFonts } from 'npm:pdf-lib@1.17.1';
import { type PageBox, stampSpot } from './sign-spot.ts';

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

// The copy that is signed: the report with one small line at the bottom left of every page,
// "Sampadha research report CASH-27238 | Verify: racrm.fintecindia.com/verify.html?r=CASH-27238",
// so every reader knows where to check it. The line is signed with the rest of the page.
export async function stampVerifyLine(pdf: Uint8Array, reportRef: string, site: string): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const host = site.replace(/^https?:\/\//, '').replace(/\/+$/, '');
  const text = `Sampadha research report ${reportRef} | Verify: ${host}/verify.html?r=${encodeURIComponent(reportRef)}`;
  for (const page of doc.getPages()) {
    const box = page.getCropBox();
    const spot = stampSpot({ ...box, rotation: page.getRotation().angle });
    page.drawText(text, { x: spot.x, y: spot.y, size: 6.5, font, color: rgb(0.35, 0.4, 0.47), rotate: degrees(spot.rotate) });
  }
  return await doc.save();
}
