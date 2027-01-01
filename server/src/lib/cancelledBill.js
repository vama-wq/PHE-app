// A supplier bill replaced by a revised one is kept, marked CANCELLED across
// every page (owner, 1 Jan 2027: "the old bill stays but has a watermark
// saying cancelled"). A PDF keeps its pages; a photo becomes a one-page PDF.
// The original file stays untouched in storage; the PO shows the marked copy.
// Returns { buffer, name } or null when the file cannot be marked (the PO then
// shows the original with a CANCELLED label).
const { PDFDocument, StandardFonts, rgb, degrees } = require('pdf-lib');

const RED = rgb(0.86, 0.1, 0.1);

function stamp(page, font, line) {
  const { width, height } = page.getSize();
  const text = 'CANCELLED';
  const angle = Math.atan2(height, width);                 // along the page's diagonal
  const diag = Math.sqrt(width * width + height * height);
  let size = 200;
  while (size > 20 && font.widthOfTextAtSize(text, size) > diag * 0.7) size -= 4;
  const w = font.widthOfTextAtSize(text, size);
  const h = font.heightAtSize(size) * 0.7;
  const cx = width / 2, cy = height / 2;
  // drawText rotates about its origin: put the origin so the word's middle sits at the page's middle.
  const x = cx - (w / 2) * Math.cos(angle) + (h / 2) * Math.sin(angle);
  const y = cy - (w / 2) * Math.sin(angle) - (h / 2) * Math.cos(angle);
  page.drawText(text, { x, y, size, font, color: RED, opacity: 0.32, rotate: degrees((angle * 180) / Math.PI) });
  // A plain line at the top and bottom saying why, so a cropped copy still shows it.
  const small = Math.max(8, Math.min(14, width / 50));
  const lw = font.widthOfTextAtSize(line, small);
  const lx = Math.max(6, (width - lw) / 2);
  page.drawRectangle({ x: 0, y: height - small * 2.2, width, height: small * 2.2, color: rgb(1, 1, 1), opacity: 0.85 });
  page.drawText(line, { x: lx, y: height - small * 1.6, size: small, font, color: RED });
  page.drawRectangle({ x: 0, y: 0, width, height: small * 2.2, color: rgb(1, 1, 1), opacity: 0.85 });
  page.drawText(line, { x: lx, y: small * 0.6, size: small, font, color: RED });
}

async function imageBytes(buffer, mimetype) {
  const t = String(mimetype || '').toLowerCase();
  if (t === 'image/jpeg' || t === 'image/jpg') return { kind: 'jpg', bytes: buffer };
  if (t === 'image/png') return { kind: 'png', bytes: buffer };
  // Other photos (GIF, BMP, TIFF…): turned into PNG first when the image library can read them.
  try {
    const { Jimp } = require('jimp');
    const img = await Jimp.read(buffer);
    return { kind: 'png', bytes: await img.getBuffer('image/png') };
  } catch { return null; }
}

// Some billing software writes a broken index table at the end of the PDF
// (Anant Enterprise's bill 1650: "xref 7" with no start number). PDF viewers
// skip past it; here the table is dropped and the file read object by object.
async function loadPdf(buffer) {
  const opts = { ignoreEncryption: true, throwOnInvalidObject: false, updateMetadata: false };
  try { return await PDFDocument.load(buffer, opts); } catch (e) {
    const text = buffer.toString('latin1');
    const fixed = text.replace(/\nxref\s[\s\S]*?(?=trailer)/g, '\n').replace(/startxref\s+\d+\s*/g, '');
    if (fixed === text) throw e;
    return PDFDocument.load(Buffer.from(fixed, 'latin1'), opts);
  }
}

const sniff = (buffer, name) => {
  const head = buffer.slice(0, 8);
  if (head.slice(0, 5).toString() === '%PDF-') return 'application/pdf';
  if (head[0] === 0xff && head[1] === 0xd8) return 'image/jpeg';
  if (head[0] === 0x89 && head.slice(1, 4).toString() === 'PNG') return 'image/png';
  const ext = String(name || '').toLowerCase().split('.').pop();
  return { gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff' }[ext] || '';
};

// line: e.g. "Cancelled 01.01.2027 — replaced by the revised bill 1650 (P PHE 77)"
async function markCancelled(buffer, originalName, line) {
  if (!buffer || !buffer.length) return null;
  const type = sniff(buffer, originalName);
  const base = String(originalName || 'bill').replace(/\.[^.]+$/, '');
  try {
    let doc;
    if (type === 'application/pdf') {
      doc = await loadPdf(buffer);
    } else {
      const img = await imageBytes(buffer, type);
      if (!img) return null;
      doc = await PDFDocument.create();
      const pic = img.kind === 'jpg' ? await doc.embedJpg(img.bytes) : await doc.embedPng(img.bytes);
      // Fit the photo on a page about A4 wide, keeping its shape.
      const scale = Math.min(1, 842 / Math.max(pic.width, pic.height));
      const page = doc.addPage([pic.width * scale, pic.height * scale]);
      page.drawImage(pic, { x: 0, y: 0, width: pic.width * scale, height: pic.height * scale });
    }
    const font = await doc.embedFont(StandardFonts.HelveticaBold);
    for (const page of doc.getPages()) stamp(page, font, line);
    doc.setTitle(`CANCELLED — ${base}`);
    return { buffer: Buffer.from(await doc.save()), name: `CANCELLED_${base}.pdf` };
  } catch (e) {
    console.error('[cancelled bill] could not mark:', e.message);
    return null;
  }
}

module.exports = { markCancelled };
