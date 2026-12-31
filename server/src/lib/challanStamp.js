// The signatory stamp as it may leave the server (owner, 31 Dec 2026: "stamp
// can be used to make the delivery challan, but [not] downloadable for anyone
// in the app not even accounts, and stamp in challan also should be difficult
// [to] screenshot and use").
//
// The clean stamp never leaves the server. Every copy that does is a new
// picture with the challan's own number and date written across the whole
// stamp in the stamp's own ink colour — so a saved or screenshotted stamp
// carries "EDC-PHE-05/26-27 · 31.12.2026" through the signature and is no use
// on any other paper. The owner's preview carries "SPECIMEN · NOT VALID".
const { Jimp, loadFont } = require('jimp');
const fonts = require('jimp/fonts');

let fontP = null;
const font = () => (fontP ||= loadFont(fonts.SANS_32_BLACK));

// The stamp's ink colour: the average of its dark, opaque pixels.
function inkOf(img) {
  const d = img.bitmap.data;
  let r = 0, g = 0, b = 0, n = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 200) continue;
    if (d[i] + d[i + 1] + d[i + 2] > 450) continue;     // paper, not ink
    r += d[i]; g += d[i + 1]; b += d[i + 2]; n++;
  }
  return n ? { r: Math.round(r / n), g: Math.round(g / n), b: Math.round(b / n) } : { r: 40, g: 40, b: 130 };
}

async function securedStamp(raw, label, { opacity = 0.34 } = {}) {
  if (!raw?.b64) return null;
  const st = await Jimp.read(Buffer.from(raw.b64, 'base64'));
  if (st.bitmap.width > 900) st.resize({ w: 900 });
  const W = st.bitmap.width, H = st.bitmap.height;
  const ink = inkOf(st);

  // A sheet bigger than the stamp, filled with the label in rows (each row
  // shifted), turned at an angle, then cut to the stamp's size.
  const D = Math.ceil(Math.hypot(W, H)) + 80;
  const sheet = new Jimp({ width: D, height: D, color: 0x00000000 });
  const f = await font();
  const line = `${label}   ·   `.repeat(Math.ceil(D / 300) + 2);
  for (let y = 0, row = 0; y < D; y += 44, row++) sheet.print({ font: f, x: -((row * 97) % 260), y, text: line });
  const d = sheet.bitmap.data;
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3];
    if (!a) continue;
    d[i] = ink.r; d[i + 1] = ink.g; d[i + 2] = ink.b;
    d[i + 3] = Math.round(a * opacity);
  }
  sheet.rotate({ deg: 16 });
  const SW = sheet.bitmap.width, SH = sheet.bitmap.height;
  sheet.crop({ x: Math.max(0, Math.round((SW - W) / 2)), y: Math.max(0, Math.round((SH - H) / 2)), w: W, h: H });

  // White ground under the stamp, so the picture is one flat image (no
  // see-through stamp to lift off), the stamp on it, the label over both.
  const out = new Jimp({ width: W, height: H, color: 0xffffffff });
  out.composite(st, 0, 0);
  out.composite(sheet, 0, 0);
  // Fine wavy lines in the stamp's own ink across the whole picture, as on a
  // cheque: the light label alone could be lifted off with one levels
  // adjustment; lines in the same ink as the stamp cannot.
  guilloche(out, ink, label);
  const buf = await out.getBuffer('image/png');
  return { mime: 'image/png', b64: buf.toString('base64') };
}

// The waves differ by challan (their phase comes from the label), so two
// challans' stamps never match line for line.
function guilloche(img, ink, label) {
  const { width: W, height: H, data } = img.bitmap;
  let seed = 0; for (const ch of String(label)) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  const ph = (k) => ((seed >>> (k % 24)) % 628) / 100;
  const put = (x, y, a) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const i = (y * W + x) * 4, t = a;
    data[i] = Math.round(data[i] * (1 - t) + ink.r * t);
    data[i + 1] = Math.round(data[i + 1] * (1 - t) + ink.g * t);
    data[i + 2] = Math.round(data[i + 2] * (1 - t) + ink.b * t);
  };
  const GAP = 26;
  for (let k = 0, base = -GAP; base < H + GAP; base += GAP, k++) {
    const amp = 7 + (k % 3) * 2, per = 70 + (k % 4) * 9, p = ph(k);
    for (let x = 0; x < W; x++) {
      const y = base + amp * Math.sin((x / per) * 2 * Math.PI + p) + 3 * Math.sin((x / 23) + p * 2);
      const y0 = Math.floor(y), fr = y - y0;
      put(x, y0, 0.9 * (1 - fr));
      put(x, y0 + 1, 0.9 * fr);
    }
  }
}

const ddmmyyyy = (s) => { const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}.${m[2]}.${m[1]}` : String(s || ''); };

// The stamp for one challan's print.
const stampForChallan = (raw, ch) => securedStamp(raw, `${ch.challan_no} · ${ddmmyyyy(ch.challan_date)}`);
// The owner's look at what she uploaded.
const specimenStamp = (raw) => securedStamp(raw, 'SPECIMEN · NOT VALID', { opacity: 0.5 });

module.exports = { stampForChallan, specimenStamp };
