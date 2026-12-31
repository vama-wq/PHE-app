require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
// Force IPv4 DNS resolution — Railway/Node 22 defaults to IPv6 which can't reach Supabase
const dns = require('dns');
dns.setDefaultResultOrder('ipv4first');
const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');
const { initDB } = require('./db');
const { authenticate } = require('./middleware/auth');

const app = express();
const PORT = process.env.PORT || 3001;

app.use(cors({
  origin: [
    process.env.CLIENT_URL || 'http://localhost:5173',
    /^http:\/\/192\.168\./,
    /^http:\/\/10\./,
  ],
  credentials: true
}));
// The WhatsApp webhook's signature is over the raw bytes, so keep them for it.
app.use(express.json({
  verify: (req, _res, buf) => { if (req.originalUrl.startsWith('/api/whatsapp/webhook')) req.rawBody = buf; },
}));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

// ── Lightweight liveness probe ───────────────────────────────────────────────
// No DB / auth — returns instantly. Used by the keep-alive pinger (GitHub
// Actions) to stop Render's free tier from sleeping the container, and is handy
// for uptime monitoring.
app.get('/healthz', (req, res) => res.json({ ok: true, ts: Date.now(), rev: (process.env.RENDER_GIT_COMMIT || '').slice(0, 7) || undefined }));

// ── Serve uploaded files via Supabase Storage proxy ──────────────────────────
// Maintains backward compat: frontend still uses /uploads/folder/filename URLs
//
// Login required, like every /api route (11 Nov 2026): drawings, invoices, QC
// reports and photos used to open for anyone holding the link. The app's own
// links, thumbnails and new tabs are same-origin, so the login cookie goes
// with them. A file opened in a tab of its own after the login has ended
// (8 hours, or the owner logged the device out) lands on the login page
// rather than a bare JSON error; thumbnails and in-page downloads get the 401.
function fileLogin(req, res, next) {
  const dest = req.get('sec-fetch-dest');   // Safari before 16.4 sends none — go by Accept
  const page = dest ? dest === 'document' : /^text\/html/i.test(req.get('accept') || '');
  if (!page) return authenticate(req, res, next);
  const json = res.json.bind(res);
  res.json = (body) => (res.statusCode === 401 ? res.redirect('/login') : json(body));
  return authenticate(req, res, (err) => { res.json = json; next(err); });
}
app.get('/uploads/*', fileLogin, async (req, res) => {
  const storagePath = req.params[0]; // e.g. 'product-photos/1234_img.jpg'
  try {
    const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
    const { data, error } = await supabase.storage.from('phe-uploads').download(storagePath);
    if (error || !data) return res.status(404).send('File not found');
    const buf = Buffer.from(await data.arrayBuffer());
    // Trust the EXTENSION over the blob's own type: Supabase hands back a
    // generic type often enough that a generated .html job card was served as
    // application/octet-stream and shown to the floor as source code.
    const ext = String(storagePath).split('.').pop().toLowerCase();
    const BY_EXT = {
      html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8',
      pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
      gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
      csv: 'text/csv; charset=utf-8', txt: 'text/plain; charset=utf-8',
      json: 'application/json; charset=utf-8',
      xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      xls: 'application/vnd.ms-excel',
    };
    res.set('Content-Type', BY_EXT[ext] || data.type || 'application/octet-stream');
    // private: the browser keeps its copy for the day, but no shared cache
    // (Cloudflare, a proxy) may store a file that needs a login to see.
    res.set('Cache-Control', 'private, max-age=86400');
    res.send(buf);
  } catch (err) {
    res.status(500).send('Error fetching file');
  }
});

app.use('/api/auth',            require('./routes/auth'));
app.use('/api/customers',       require('./routes/customers'));
app.use('/api/products',        require('./routes/products'));
app.use('/api/orders',          require('./routes/orders'));
app.use('/api/job-cards',       require('./routes/jobCards'));
app.use('/api/inventory',       require('./routes/inventory'));
app.use('/api/drawings',        require('./routes/drawings'));
app.use('/api/drawing-agent',   require('./routes/drawingAgent'));
app.use('/api/production',      require('./routes/production'));
app.use('/api/dispatch',        require('./routes/dispatch'));
app.use('/api/challans',        require('./routes/challans'));
app.use('/api/activity',        require('./routes/activity'));
app.use('/api/qc',              require('./routes/qc'));
app.use('/api/suppliers',       require('./routes/suppliers'));
app.use('/api/purchase-orders', require('./routes/purchaseOrders'));
app.use('/api/export',          require('./routes/export'));
app.use('/api/reports',         require('./routes/reports'));
app.use('/api/import',          require('./routes/import'));
app.use('/api/finished-goods',  require('./routes/finishedGoods'));
app.use('/api/customer-queries', require('./routes/customerQueries'));
app.use('/api/notifications',    require('./routes/notifications'));
app.use('/api/work',             require('./routes/work'));
app.use('/api/manufacturing',    require('./routes/manufacturing'));
app.use('/api/backup',           require('./routes/backup'));
app.use('/api/prospects',        require('./routes/prospects'));
app.use('/api/petty-cash',       require('./routes/pettyCash'));
app.use('/api/payroll',          require('./routes/payroll'));
app.use('/api/plating',          require('./routes/plating'));
app.use('/api/capa',             require('./routes/capa'));
app.use('/api/whatsapp',         require('./routes/whatsapp'));
app.use('/api/linkedin',         require('./routes/linkedin'));
// Owner's marketing dashboard API (31 Dec 2026), owner only. The page itself is /marketing.
app.use('/api/marketing',        require('./routes/marketing'));

// Prospecting left the factory app for the marketing dashboard (31 Dec 2026). Old links
// (agent emails, bookmarks) land on the matching dashboard page instead of a blank screen.
const OLD_PROSPECTING = { '': '/marketing/leads', '/social': '/marketing/social', '/linkedin': '/marketing/social', '/linkedin-connections': '/marketing/social' };
app.get(['/prospecting', '/prospecting/*'], (req, res) => {
  const rest = req.path.replace(/^\/prospecting/, '').replace(/\/+$/, '');
  res.redirect(302, OLD_PROSPECTING[rest] || '/marketing');
});

// Serve React client in production
if (process.env.NODE_ENV === 'production') {
  const clientDist = path.join(__dirname, '../../client/dist');
  app.use(express.static(clientDist));
  // The marketing dashboard is its own page (client/marketing.html); its routes live under /marketing.
  app.get(['/marketing', '/marketing/*'], (req, res) => res.sendFile(path.join(clientDist, 'marketing.html')));
  app.get('*', (req, res) => res.sendFile(path.join(clientDist, 'index.html')));
}

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: err.message || 'Internal server error' });
});

// Start serving immediately, then run DB migrations in the background.
// The schema already exists and migrations are idempotent, so requests are safe
// during/after migration. This keeps cold starts fast (important on Render's
// free tier, which sleeps the container) and prevents a slow or lock-blocked
// migration from stalling the whole boot — which previously showed users an
// endless "Application loading" screen.
const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`\nPHE Server running at http://localhost:${PORT}`);
  console.log(`Environment: ${process.env.NODE_ENV}`);
});
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\n⚠️  Port ${PORT} is already in use.`);
    process.exit(1);
  } else throw err;
});

// WhatsApp alerts: normally started once migrations finish; the fallback timer
// starts it anyway if a migration hangs (it makes sure of its own tables).
//
// SKIP_INITDB=1 (a local preview pointed at the live database): no migrations and no
// WhatsApp worker, so the preview never changes the database or sends alerts twice.
const { startWhatsAppWorker } = require('./lib/whatsapp');
if (process.env.SKIP_INITDB !== '1') {
  initDB()
    .then(() => console.log('Database migrations complete'))
    .catch((err) => console.error('initDB failed (server still running, will work once DB is reachable):', err.message))
    .finally(() => startWhatsAppWorker());
  setTimeout(startWhatsAppWorker, 60000).unref();
} else {
  console.log('SKIP_INITDB=1: database migrations and the WhatsApp worker are skipped');
}

// Async route handlers here mostly lack try/catch; without these handlers a
// single rejected promise (e.g. a transient DB error mid-request) kills the
// whole process on modern Node (exit 1) and takes the app down for everyone.
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection (request likely failed, server kept alive):', reason);
});
process.on('uncaughtException', (err) => {
  console.error('Uncaught exception — exiting so the platform restarts us cleanly:', err);
  process.exit(1);
});
