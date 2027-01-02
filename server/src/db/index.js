const { Pool } = require('pg');
const bcrypt = require('bcryptjs');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false,
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
  family: 4,  // Force IPv4 — Render free tier doesn't support IPv6
});

pool.on('error', (err) => {
  console.error('Unexpected pool error', err);
});

// Thin async wrapper over pg pool
const db = {
  /** Return first matching row, or null */
  async get(sql, params = []) {
    const { rows } = await pool.query(sql, params);
    return rows[0] || null;
  },

  /** Return all matching rows */
  async all(sql, params = []) {
    const { rows } = await pool.query(sql, params);
    return rows;
  },

  /** Execute a statement (UPDATE / DELETE / INSERT without RETURNING) */
  async run(sql, params = []) {
    const result = await pool.query(sql, params);
    return result;
  },

  /** INSERT … RETURNING id — returns the new row's id */
  async insert(sql, params = []) {
    const insertSql = sql.trimEnd().replace(/;?\s*$/, '') + ' RETURNING id';
    const { rows } = await pool.query(insertSql, params);
    return { lastInsertRowid: rows[0]?.id || null };
  },

  /** Run multiple statements inside a single transaction */
  async withTransaction(fn) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  },

  pool,
};

function getDB() {
  return db;
}

async function initDB(retries = 20, delayMs = 10000) {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      // ── Self-heal: clear zombie transactions before running startup DDL ──────
      // On Render's free tier the container is spun down after idle. If it's
      // killed mid-query it can leave an 'idle in transaction' session on the
      // Supabase pooler that still holds locks. On the next cold start the very
      // first migration below (ALTER TABLE … needs an exclusive lock) blocks on
      // that zombie, the boot hangs, and the app shows "Application loading"
      // forever. Terminate any stale idle-in-transaction session first so the
      // migrations can always acquire their locks.
      try {
        const z = await pool.query(`
          SELECT pg_terminate_backend(pid) FROM pg_stat_activity
          WHERE datname = current_database()
            AND state = 'idle in transaction'
            AND state_change < now() - interval '20 seconds'
        `);
        if (z.rowCount) console.log(`Cleared ${z.rowCount} stale idle-in-transaction session(s) before migrations`);
      } catch (e) {
        console.warn('Zombie-connection cleanup skipped:', e.message);
      }

      // Run idempotent migrations
      await pool.query(`ALTER TABLE job_card_holds ADD COLUMN IF NOT EXISTS notes TEXT`);
      // Sales prospecting: B2B lead lists researched in Claude Code, reviewed & exported in-app
      await pool.query(`
        CREATE TABLE IF NOT EXISTS prospects (
          id            SERIAL PRIMARY KEY,
          company       TEXT NOT NULL,
          city          TEXT,
          state         TEXT,
          country       TEXT DEFAULT 'India',
          segment       TEXT NOT NULL,
          email         TEXT,
          phone         TEXT,
          contact_role  TEXT,
          product_fit   TEXT,
          priority      TEXT NOT NULL DEFAULT 'M',
          status        TEXT NOT NULL DEFAULT 'new',
          source        TEXT DEFAULT 'claude-research',
          notes         TEXT,
          created_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_prospects_segment ON prospects(segment)`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_prospects_status  ON prospects(status)`);
      // De-dupe guard: same company+email won't be inserted twice by the seeder
      await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS uniq_prospect_company_email ON prospects(lower(company), lower(coalesce(email,'')))`);
      // Application category (e.g. "Boilers & steam") — for region+application filtering & tailored emails
      await pool.query(`ALTER TABLE prospects ADD COLUMN IF NOT EXISTS application TEXT`);
      // Per-prospect tailored campaign copy (e.g. business cards from an expo) — bespoke email + WhatsApp per company
      await pool.query(`ALTER TABLE prospects ADD COLUMN IF NOT EXISTS email_subject TEXT`);
      await pool.query(`ALTER TABLE prospects ADD COLUMN IF NOT EXISTS email_body TEXT`);
      await pool.query(`ALTER TABLE prospects ADD COLUMN IF NOT EXISTS whatsapp_msg TEXT`);
      // Call talking points / pitch for phoning the prospect (shown alongside the campaign copy)
      await pool.query(`ALTER TABLE prospects ADD COLUMN IF NOT EXISTS call_script TEXT`);
      // Multi-touch campaign sequence (JSON): several dated emails + calls per prospect (e.g. Gulf nurture)
      await pool.query(`ALTER TABLE prospects ADD COLUMN IF NOT EXISTS campaign_sequence TEXT`);
      // Office / board / sales landline to CALL — kept apart from `phone`, which drives WhatsApp links
      await pool.query(`ALTER TABLE prospects ADD COLUMN IF NOT EXISTS office_phone TEXT`);
      // Became a customer (owner, 13 Nov 2026): the Customers record a won prospect was turned into or linked to
      await pool.query(`ALTER TABLE prospects ADD COLUMN IF NOT EXISTS customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL`);
      // Campaign tracking (owner, 26 Oct 2026): which touch went out to whom, on which channel —
      // touch_key = the campaign touch ('awareness', 'product', …) or 'call1'…'call3' for the call scripts.
      await pool.query(`
        CREATE TABLE IF NOT EXISTS prospect_touches (
          id          SERIAL PRIMARY KEY,
          prospect_id INTEGER NOT NULL REFERENCES prospects(id) ON DELETE CASCADE,
          segment     TEXT NOT NULL,
          touch_key   TEXT NOT NULL,
          channel     TEXT NOT NULL CHECK (channel IN ('email','whatsapp','call')),
          note        TEXT,
          done_by     INTEGER REFERENCES users(id) ON DELETE SET NULL,
          done_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (prospect_id, touch_key, channel)
        )`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_prospect_touches_segment ON prospect_touches(segment, touch_key, channel)`);
      // Status history per prospect (who moved it, when, and why)
      await pool.query(`
        CREATE TABLE IF NOT EXISTS prospect_status_log (
          id          SERIAL PRIMARY KEY,
          prospect_id INTEGER NOT NULL REFERENCES prospects(id) ON DELETE CASCADE,
          from_status TEXT,
          to_status   TEXT NOT NULL,
          note        TEXT,
          changed_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
          changed_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_prospect_status_log_p ON prospect_status_log(prospect_id, changed_at DESC)`);
      // LinkedIn calendar (26 Oct 2026): which planned posts went out; the posts themselves are defined in the client
      await pool.query(`
        CREATE TABLE IF NOT EXISTS linkedin_posts (
          post_key  TEXT PRIMARY KEY,
          posted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          posted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          url       TEXT,
          note      TEXT
        )`);
      // Social plan (owner, 13 Nov 2026): each week's LinkedIn / Instagram / YouTube posts, written by the social
      // agent. The owner approves a week in the app; the agent then schedules exactly that content without asking
      // again. approved_hash pins the approval to the content: any change to the plan makes it a draft again.
      await pool.query(`
        CREATE TABLE IF NOT EXISTS social_plan (
          week_key      TEXT PRIMARY KEY,
          post_date     DATE NOT NULL,
          topic         TEXT,
          plan          JSONB NOT NULL,
          plan_hash     TEXT NOT NULL,
          status        TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','changes_requested')),
          approved_hash TEXT,
          approved_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
          approved_at   TIMESTAMPTZ,
          change_note   TEXT,
          change_by     INTEGER REFERENCES users(id) ON DELETE SET NULL,
          change_at     TIMESTAMPTZ,
          results       JSONB,
          updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
      // LinkedIn connections (owner, 16 Nov 2026): the daily connection work moves out of the Excel workbook into
      // the app. The LinkedIn agent fills these tables every evening: who to invite today (with the note to copy),
      // who accepted and needs a thank-you, new people it found, groups to join with posts for them, and ideas to
      // grow from people who accepted. The owner presses Connect / posts / sends notes herself on LinkedIn.
      await pool.query(`
        CREATE TABLE IF NOT EXISTS li_people (
          id           SERIAL PRIMARY KEY,
          slug         TEXT UNIQUE NOT NULL,
          profile_url  TEXT NOT NULL,
          person       TEXT NOT NULL,
          title        TEXT,
          role         TEXT,
          company      TEXT,
          place        TEXT,
          list_name    TEXT,
          phase        TEXT,
          phase_order  INTEGER NOT NULL DEFAULT 9,
          plan_date    DATE,
          note         TEXT,
          use_note     BOOLEAN NOT NULL DEFAULT FALSE,
          why          TEXT,
          message      TEXT,
          company_page TEXT,
          prospect_id  INTEGER REFERENCES prospects(id) ON DELETE SET NULL,
          sent_at      TIMESTAMPTZ,
          sent_by      INTEGER REFERENCES users(id) ON DELETE SET NULL,
          sent_how     TEXT,
          pending_seen DATE,
          accepted_on  DATE,
          thanked_at   TIMESTAMPTZ,
          thanked_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
          skipped_at   TIMESTAMPTZ,
          skip_reason  TEXT,
          check_note   TEXT,
          source       TEXT NOT NULL DEFAULT 'agent',
          added_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS li_groups (
          group_key  TEXT PRIMARY KEY,
          name       TEXT NOT NULL,
          url        TEXT NOT NULL,
          area       TEXT,
          region     TEXT,
          members    TEXT,
          who        TEXT,
          why        TEXT,
          rules      TEXT,
          status     TEXT NOT NULL DEFAULT 'suggested' CHECK (status IN ('suggested','requested','joined','skip')),
          status_at  TIMESTAMPTZ,
          added_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS li_group_posts (
          post_key   TEXT PRIMARY KEY,
          area       TEXT,
          kind       TEXT,
          title      TEXT,
          body       TEXT NOT NULL,
          image      TEXT,
          status     TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready','posted','skip')),
          posted_in  TEXT,
          posted_at  TIMESTAMPTZ,
          posted_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
          added_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS li_ideas (
          idea_key   TEXT PRIMARY KEY,
          day        DATE NOT NULL,
          person_id  INTEGER REFERENCES li_people(id) ON DELETE CASCADE,
          kind       TEXT,
          text       TEXT NOT NULL,
          copy_text  TEXT,
          link       TEXT,
          done_at    TIMESTAMPTZ,
          done_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
          added_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS li_checks (
          id               SERIAL PRIMARY KEY,
          checked_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          connections_read INTEGER,
          pending          INTEGER,
          accepted_new     INTEGER,
          not_found        JSONB,
          note             TEXT
        )`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS li_searched (
          company     TEXT PRIMARY KEY,
          prospect_id INTEGER REFERENCES prospects(id) ON DELETE SET NULL,
          searched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          found       INTEGER NOT NULL DEFAULT 0
        )`);
      // Marketing dashboard (owner, 31 Dec 2026): figures that live on the owner's Mac (SEO, tenders,
      // blog, Gmail outreach, agents) are copied here by a small job every ~30 minutes, one row per key.
      // Shapes: MARKETING_SNAPSHOTS.md. Read by GET /api/marketing/snapshots.
      await pool.query(`
        CREATE TABLE IF NOT EXISTS marketing_snapshots (
          key        TEXT PRIMARY KEY,
          data       JSONB NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS backup_log (
          id SERIAL PRIMARY KEY,
          backup_date   DATE NOT NULL,
          completed_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          status        TEXT NOT NULL,
          db_bytes      BIGINT,
          file_count    INTEGER,
          storage_bytes BIGINT,
          failures      INTEGER,
          total_bytes   BIGINT,
          host          TEXT
        )`);
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS qc_rejected BOOLEAN DEFAULT FALSE`);
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS qc_rejection_notes TEXT`);
      await pool.query(`ALTER TABLE finished_goods_log ADD COLUMN IF NOT EXISTS client_code TEXT`);
      await pool.query(`ALTER TABLE finished_goods_log ADD COLUMN IF NOT EXISTS client_name TEXT`);
      await pool.query(`ALTER TABLE finished_goods_log ADD COLUMN IF NOT EXISTS outward_type TEXT`);
      await pool.query(`ALTER TABLE finished_goods_log ADD COLUMN IF NOT EXISTS reason TEXT`);
      await pool.query(`ALTER TABLE finished_goods ADD COLUMN IF NOT EXISTS base_drawing_no TEXT`);
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS qc_dispatch_qty INTEGER DEFAULT NULL`);
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS qc_fg_qty INTEGER DEFAULT NULL`);
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS qc_route TEXT DEFAULT NULL`);
      // Finished goods log traceability: track which job card / order / customer each inward came from
      await pool.query(`ALTER TABLE finished_goods_log ADD COLUMN IF NOT EXISTS job_card_no TEXT`);
      await pool.query(`ALTER TABLE finished_goods_log ADD COLUMN IF NOT EXISTS order_code TEXT`);
      await pool.query(`ALTER TABLE finished_goods_log ADD COLUMN IF NOT EXISTS customer_code TEXT`);

      // Finished Goods storage locations (predefined labels). Location is a recorded
      // label only — stock is still one total qty per product (base_drawing_no).
      await pool.query(`
        CREATE TABLE IF NOT EXISTS finished_goods_locations (
          id         SERIAL PRIMARY KEY,
          name       TEXT NOT NULL,
          active     BOOLEAN NOT NULL DEFAULT TRUE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
      await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS uniq_fg_location_name ON finished_goods_locations(lower(name))`);
      await pool.query(`ALTER TABLE finished_goods ADD COLUMN IF NOT EXISTS location TEXT`);       // latest/primary storage location
      await pool.query(`ALTER TABLE finished_goods_log ADD COLUMN IF NOT EXISTS location TEXT`);   // location per movement

      // Finished-Goods order type: not a production order (no job card). After drawing
      // approval an "inventory QC report" is uploaded, then it goes to QC which picks the
      // FG stock + location per item; dispatch deducts the FG stock.
      await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS fg_qc_report_file TEXT`);
      await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS fg_qc_report_original_name TEXT`);
      await pool.query(`ALTER TABLE order_items ADD COLUMN IF NOT EXISTS fg_source_id INTEGER`);   // chosen finished_goods.id
      await pool.query(`ALTER TABLE order_items ADD COLUMN IF NOT EXISTS fg_location TEXT`);        // chosen storage location
      await pool.query(`ALTER TABLE order_items ADD COLUMN IF NOT EXISTS fg_qc_qty INTEGER`);       // qty approved from stock
      await pool.query(`ALTER TABLE order_items ADD COLUMN IF NOT EXISTS fg_qc_done BOOLEAN DEFAULT FALSE`);
      await pool.query(`ALTER TABLE order_items ADD COLUMN IF NOT EXISTS fg_dispatched BOOLEAN DEFAULT FALSE`);
      // FG orders may record a drawing entry (inventory selection) without a file
      await pool.query(`ALTER TABLE order_drawings ALTER COLUMN file_path DROP NOT NULL`);
      await pool.query(`ALTER TABLE order_drawings ALTER COLUMN file_name DROP NOT NULL`);
      // Gujarati item name for the shopfloor — copyable in the UI, included in exports
      await pool.query(`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS name_gu TEXT`);
      // Accounts-added items need owner approval before they become usable
      await pool.query(`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS approval_status TEXT DEFAULT 'approved'`);
      // Finished-goods inventory job cards: short 4-stage checklist, material drawn
      // from the Finished Goods store (fg_source_id) at creation.
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS is_fg BOOLEAN DEFAULT FALSE`);
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS fg_source_id INTEGER`);
      // Actual dispatch moment (dispatch_date is only the planned/target date)
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS dispatched_at TIMESTAMPTZ`);
      // Replacement cards: query resolved as "replaced" spawns a fresh production
      // run tagged with the query; dispatching it needs no new invoice.
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS replacement_query_id INTEGER`);

      // Office Expense — Petty Cash ledger: accounts records expenses, owner
      // records top-ups. Record-only (no approval); balance = top_ups − expenses.
      await pool.query(`
        CREATE TABLE IF NOT EXISTS petty_cash_entries (
          id          SERIAL PRIMARY KEY,
          entry_date  DATE NOT NULL,
          entry_type  TEXT NOT NULL CHECK (entry_type IN ('expense','top_up')),
          category    TEXT,
          description TEXT,
          paid_to     TEXT,
          amount      NUMERIC NOT NULL CHECK (amount > 0),
          receipt_file TEXT,
          receipt_original_name TEXT,
          created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_petty_cash_date ON petty_cash_entries(entry_date)`);
      await pool.query(`ALTER TABLE petty_cash_entries ENABLE ROW LEVEL SECURITY`).catch(() => {});

      // PO chat parity with order chat: attachments + @mentions (→ dashboard notifications)
      await pool.query(`
        CREATE TABLE IF NOT EXISTS purchase_order_message_attachments (
          id         SERIAL PRIMARY KEY,
          message_id INTEGER NOT NULL REFERENCES purchase_order_messages(id) ON DELETE CASCADE,
          file_path  TEXT NOT NULL,
          file_name  TEXT,
          file_size  BIGINT,
          mime_type  TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS purchase_order_message_mentions (
          id                SERIAL PRIMARY KEY,
          message_id        INTEGER NOT NULL REFERENCES purchase_order_messages(id) ON DELETE CASCADE,
          po_id             INTEGER NOT NULL,
          mentioned_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          is_read           INTEGER NOT NULL DEFAULT 0,
          created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
      await pool.query(`ALTER TABLE purchase_order_message_attachments ENABLE ROW LEVEL SECURITY`).catch(() => {});
      await pool.query(`ALTER TABLE purchase_order_message_mentions ENABLE ROW LEVEL SECURITY`).catch(() => {});

      // Petty cash: fixed categories (owner-managed) + Machinery "paid to" companies.
      await pool.query(`
        CREATE TABLE IF NOT EXISTS petty_cash_categories (
          id SERIAL PRIMARY KEY, name TEXT NOT NULL, created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
      await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS uniq_pc_category ON petty_cash_categories(lower(name))`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS petty_cash_companies (
          id SERIAL PRIMARY KEY, name TEXT NOT NULL, created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
      await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS uniq_pc_company ON petty_cash_companies(lower(name))`);
      // Jay Bhramani (Machinery) entries are recorded but don't reduce cash-in-hand.
      await pool.query(`ALTER TABLE petty_cash_entries ADD COLUMN IF NOT EXISTS affects_cash BOOLEAN NOT NULL DEFAULT TRUE`);
      for (const c of ['Office Expense', 'Plating Transportation', 'Machinery', 'Sampling', 'Employee Expense', 'Salary', 'Purchase Payment', 'Plating', 'Purchase Transport', 'Bank Withdrawal', 'Bank Transfer']) {
        await pool.query(`INSERT INTO petty_cash_categories (name) VALUES ($1) ON CONFLICT DO NOTHING`, [c]);
      }
      await pool.query(`INSERT INTO petty_cash_companies (name) VALUES ($1) ON CONFLICT DO NOTHING`, ['Jay Bhramani']);
      await pool.query(`ALTER TABLE petty_cash_categories ENABLE ROW LEVEL SECURITY`).catch(() => {});
      await pool.query(`ALTER TABLE petty_cash_companies ENABLE ROW LEVEL SECURITY`).catch(() => {});
      // Payment method drives which account an entry hits: cash → Cash balance,
      // paid_bank → Bank balance, unpaid_bank → neither (pending; owner marks paid).
      // Replaces the old affects_cash / Jay-Bhramani rule.
      await pool.query(`ALTER TABLE petty_cash_entries ADD COLUMN IF NOT EXISTS payment_method TEXT NOT NULL DEFAULT 'cash'`);
      // Migrate legacy rows: non-cash-affecting (Jay Bhramani) → unpaid_bank, rest → cash
      await pool.query(`UPDATE petty_cash_entries SET payment_method = CASE WHEN affects_cash THEN 'cash' ELSE 'unpaid_bank' END
                        WHERE payment_method IS NULL OR payment_method = 'cash' AND affects_cash = FALSE`);
      // Sampling drafts: a Sampling petty-cash expense captures draft supplier +
      // item details. Owner approves (→ real supplier + inventory records via the
      // normal prefilled forms, ids stored here) or rejects with a reason.
      await pool.query(`
        CREATE TABLE IF NOT EXISTS petty_cash_samples (
          id SERIAL PRIMARY KEY,
          entry_id INTEGER REFERENCES petty_cash_entries(id) ON DELETE CASCADE,
          supplier_name TEXT NOT NULL,
          item_name TEXT NOT NULL,
          category TEXT,
          unit TEXT,
          sample_qty NUMERIC,
          sample_cost NUMERIC NOT NULL,
          description TEXT,
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
          rejection_reason TEXT,
          supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
          inventory_item_id INTEGER REFERENCES inventory_items(id) ON DELETE SET NULL,
          reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          reviewed_at TIMESTAMPTZ,
          created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TIMESTAMPTZ DEFAULT NOW()
        )`);
      await pool.query(`ALTER TABLE petty_cash_samples ENABLE ROW LEVEL SECURITY`).catch(() => {});
      // Repair databases where the table was created by the first cut of this
      // migration: user FKs must not block user deletion, and timestamps follow
      // the schema-wide TIMESTAMPTZ convention. Conditional → no-op thereafter.
      await pool.query(`DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname='petty_cash_samples_created_by_fkey' AND confdeltype <> 'n') THEN
          ALTER TABLE petty_cash_samples DROP CONSTRAINT petty_cash_samples_created_by_fkey;
          ALTER TABLE petty_cash_samples ADD CONSTRAINT petty_cash_samples_created_by_fkey
            FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL;
        END IF;
        IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname='petty_cash_samples_reviewed_by_fkey' AND confdeltype <> 'n') THEN
          ALTER TABLE petty_cash_samples DROP CONSTRAINT petty_cash_samples_reviewed_by_fkey;
          ALTER TABLE petty_cash_samples ADD CONSTRAINT petty_cash_samples_reviewed_by_fkey
            FOREIGN KEY (reviewed_by) REFERENCES users(id) ON DELETE SET NULL;
        END IF;
        IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='petty_cash_samples'
                   AND column_name='created_at' AND data_type='timestamp without time zone') THEN
          ALTER TABLE petty_cash_samples ALTER COLUMN created_at TYPE TIMESTAMPTZ USING created_at AT TIME ZONE 'UTC';
          ALTER TABLE petty_cash_samples ALTER COLUMN reviewed_at TYPE TIMESTAMPTZ USING reviewed_at AT TIME ZONE 'UTC';
        END IF;
      END $$`);
      // ── Payroll: employees, monthly runs, advances, leave ledger ────────────
      // Worker groups: labour (per-day, no paid leave), fixed_admin (8h std day),
      // fixed_production (10h std day). Fixed groups: salary ÷ 30 per day, +1
      // paid leave/month (carryforward, max 5 into a new year, >7 together
      // flagged); admin earns 1 extra leave in a month with 16+ days out ≥18:30 (2 Jan 2027).
      // OT for everyone = hours beyond std day at (day pay ÷ 8)/hour.
      // Accounts prepares attendance; ONLY the owner sees amounts/bank details,
      // approves the run and marks salaries paid (7th of each month).
      await pool.query(`
        CREATE TABLE IF NOT EXISTS employees (
          id SERIAL PRIMARY KEY,
          name TEXT NOT NULL,
          worker_group TEXT NOT NULL CHECK (worker_group IN ('labour','fixed_admin','fixed_production')),
          daily_rate NUMERIC,
          monthly_salary NUMERIC,
          petrol_monthly NUMERIC NOT NULL DEFAULT 0,
          advance_balance NUMERIC NOT NULL DEFAULT 0,
          bank_ac_no TEXT, ifsc_code TEXT, ac_holder_name TEXT,
          active BOOLEAN NOT NULL DEFAULT TRUE,
          joined_on DATE, notes TEXT,
          created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TIMESTAMPTZ DEFAULT NOW()
        )`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS employee_advances (
          id SERIAL PRIMARY KEY,
          employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
          amount NUMERIC NOT NULL,
          advance_date DATE NOT NULL,
          notes TEXT,
          settled BOOLEAN NOT NULL DEFAULT FALSE,
          payroll_run_id INTEGER,
          created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TIMESTAMPTZ DEFAULT NOW()
        )`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS payroll_runs (
          id SERIAL PRIMARY KEY,
          month TEXT NOT NULL UNIQUE,
          status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','approved','paid')),
          working_days INTEGER NOT NULL DEFAULT 30,
          essl_file TEXT, essl_original_name TEXT,
          prepared_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          submitted_at TIMESTAMPTZ,
          approved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          approved_at TIMESTAMPTZ, paid_at TIMESTAMPTZ,
          notes TEXT,
          created_at TIMESTAMPTZ DEFAULT NOW()
        )`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS payroll_lines (
          id SERIAL PRIMARY KEY,
          run_id INTEGER NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
          employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
          worker_group TEXT NOT NULL,
          present_days NUMERIC NOT NULL DEFAULT 0,
          absent_days NUMERIC NOT NULL DEFAULT 0,
          ot_hours NUMERIC NOT NULL DEFAULT 0,
          late_stay_days INTEGER NOT NULL DEFAULT 0,
          leave_credit_used NUMERIC NOT NULL DEFAULT 0,
          sick_credit_earned NUMERIC NOT NULL DEFAULT 0,
          long_leave_flag BOOLEAN NOT NULL DEFAULT FALSE,
          daily_rate NUMERIC, monthly_salary NUMERIC,
          petrol NUMERIC NOT NULL DEFAULT 0,
          advance_deduction NUMERIC NOT NULL DEFAULT 0,
          base_pay NUMERIC NOT NULL DEFAULT 0,
          ot_amount NUMERIC NOT NULL DEFAULT 0,
          absent_deduction NUMERIC NOT NULL DEFAULT 0,
          total_payable NUMERIC NOT NULL DEFAULT 0,
          paid BOOLEAN NOT NULL DEFAULT FALSE,
          remarks TEXT,
          UNIQUE (run_id, employee_id)
        )`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS employee_leave_ledger (
          id SERIAL PRIMARY KEY,
          employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
          entry_date DATE NOT NULL DEFAULT CURRENT_DATE,
          delta NUMERIC NOT NULL,
          reason TEXT NOT NULL CHECK (reason IN ('monthly_accrual','sick_630','used','year_trim','manual')),
          payroll_run_id INTEGER REFERENCES payroll_runs(id) ON DELETE SET NULL,
          notes TEXT,
          created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TIMESTAMPTZ DEFAULT NOW()
        )`);
      for (const t of ['employees', 'employee_advances', 'payroll_runs', 'payroll_lines', 'employee_leave_ledger']) {
        await pool.query(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`).catch(() => {});
      }
      // 4th worker group: fixed_production_nl — 10h production on fixed salary but
      // NO paid leave (every absence deducts). Widen the CHECK on existing DBs.
      await pool.query(`ALTER TABLE employees DROP CONSTRAINT IF EXISTS employees_worker_group_check`);
      await pool.query(`ALTER TABLE employees ADD CONSTRAINT employees_worker_group_check
        CHECK (worker_group IN ('labour','fixed_admin','fixed_production','fixed_production_nl'))`);

      // Account Statement ↔ Payroll links on petty_cash_entries (added after the
      // payroll tables exist): a 'Salary' entry links to the payroll line it was
      // posted from (mark-paid syncs both ways); an 'Employee Expense / Advance
      // Paid' entry links to the employee + the advance it created (deducted in
      // the worker's next run; reversed if the entry is deleted while unsettled).
      await pool.query(`ALTER TABLE petty_cash_entries ADD COLUMN IF NOT EXISTS employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL`);
      await pool.query(`ALTER TABLE petty_cash_entries ADD COLUMN IF NOT EXISTS payroll_line_id INTEGER REFERENCES payroll_lines(id) ON DELETE SET NULL`);
      await pool.query(`ALTER TABLE petty_cash_entries ADD COLUMN IF NOT EXISTS advance_id INTEGER REFERENCES employee_advances(id) ON DELETE SET NULL`);
      // Links a 'Purchase Payment' unpaid-bank entry back to the PO it settles,
      // so a PO's paid/remaining balance = its received value − Σ linked entries.
      await pool.query(`ALTER TABLE petty_cash_entries ADD COLUMN IF NOT EXISTS po_id INTEGER REFERENCES purchase_orders(id) ON DELETE SET NULL`);
      // Bank Withdrawal: a paid_bank expense (bank down) whose linked cash
      // top-up (cash up) carries transfer_entry_id → the expense; deleting the
      // expense cascades the top-up so the pair can never diverge.
      await pool.query(`ALTER TABLE petty_cash_entries ADD COLUMN IF NOT EXISTS transfer_entry_id INTEGER REFERENCES petty_cash_entries(id) ON DELETE CASCADE`);
      // Consolidate a pre-existing owner-added 'Employee Expenses' (plural) into
      // the canonical 'Employee Expense' the Employee-Expense form keys on.
      await pool.query(`UPDATE petty_cash_entries SET category='Employee Expense' WHERE category='Employee Expenses'`);
      await pool.query(`DELETE FROM petty_cash_categories WHERE name='Employee Expenses'`);

      // Paid festival holidays (owner-managed, one list per year). A holiday in a
      // run's month is paid for every worker: labour gets +1 day's rate; fixed
      // workers aren't deducted for it. payroll_lines.holiday_pay stores the
      // labour holiday amount.
      await pool.query(`
        CREATE TABLE IF NOT EXISTS holidays (
          id SERIAL PRIMARY KEY,
          holiday_date DATE NOT NULL UNIQUE,
          name TEXT NOT NULL,
          paid BOOLEAN NOT NULL DEFAULT TRUE,
          created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
      await pool.query(`ALTER TABLE holidays ENABLE ROW LEVEL SECURITY`).catch(() => {});
      await pool.query(`ALTER TABLE payroll_lines ADD COLUMN IF NOT EXISTS holiday_pay NUMERIC NOT NULL DEFAULT 0`);
      // Late-arrival penalty (graduated): late_days = count of late arrivals,
      // late_cut_minutes = total graduated cut minutes from the ESSL punch-ins,
      // late_deduction = the money (cut_minutes/60 × hourly rate).
      await pool.query(`ALTER TABLE payroll_lines ADD COLUMN IF NOT EXISTS late_days NUMERIC NOT NULL DEFAULT 0`);
      await pool.query(`ALTER TABLE payroll_lines ADD COLUMN IF NOT EXISTS late_cut_minutes NUMERIC NOT NULL DEFAULT 0`);
      await pool.query(`ALTER TABLE payroll_lines ADD COLUMN IF NOT EXISTS late_deduction NUMERIC NOT NULL DEFAULT 0`);
      // employee_advances predates payroll_runs, so its settlement backlink FK
      // couldn't be inline — add it idempotently (ON DELETE SET NULL).
      await pool.query(`DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='employee_advances_payroll_run_id_fkey') THEN
          ALTER TABLE employee_advances ADD CONSTRAINT employee_advances_payroll_run_id_fkey
            FOREIGN KEY (payroll_run_id) REFERENCES payroll_runs(id) ON DELETE SET NULL;
        END IF;
      END $$`).catch(() => {});
      // One-time-only grant of the payroll module to existing accounts users.
      // Gated behind a marker row so it never re-grants after an owner removes
      // it (permitted_modules is a JSON array in a text column).
      await pool.query(`CREATE TABLE IF NOT EXISTS app_flags (key TEXT PRIMARY KEY, set_at TIMESTAMPTZ DEFAULT NOW())`);
      const grant = await pool.query(
        `INSERT INTO app_flags (key) VALUES ('payroll_module_granted') ON CONFLICT DO NOTHING RETURNING key`);
      if (grant.rowCount === 1) {
        const { rows: accUsers } = await pool.query(
          `SELECT id, permitted_modules FROM users WHERE role='accounts' AND permitted_modules IS NOT NULL`);
        for (const u of accUsers) {
          try {
            const mods = typeof u.permitted_modules === 'string' ? JSON.parse(u.permitted_modules) : u.permitted_modules;
            if (Array.isArray(mods) && !mods.includes('payroll')) {
              mods.push('payroll');
              await pool.query('UPDATE users SET permitted_modules=$1 WHERE id=$2', [JSON.stringify(mods), u.id]);
            }
          } catch { /* leave malformed lists untouched */ }
        }
      }

      // Owner can bypass drawing approval per order (button on the order page,
      // reversible). Replaces the old hardcoded client-side list — those orders
      // are migrated here once.
      await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS drawing_bypassed BOOLEAN NOT NULL DEFAULT FALSE`);
      await pool.query(
        `UPDATE orders SET drawing_bypassed=TRUE WHERE drawing_bypassed=FALSE AND order_code = ANY($1)`,
        [['ORD-017-26', 'ORD-020-26', 'ORD-024-26', 'ORD-053-26', 'ORD-064-26', 'ORD-067-26', 'ORD-069-26', 'ORD-075-26']]);
      // Finished goods carry the product family (picked first on manual entry;
      // copied from the order item on production/return inwards). Backfill from
      // each row's job card → order item.
      await pool.query(`ALTER TABLE finished_goods ADD COLUMN IF NOT EXISTS product_code TEXT`);
      await pool.query(`
        UPDATE finished_goods fg SET product_code = oi.product_code
        FROM job_cards jc JOIN order_items oi ON oi.id = jc.order_item_id
        WHERE jc.id = fg.job_card_id AND fg.product_code IS NULL AND oi.product_code IS NOT NULL`);
      // Per-BOM-line deduction tracking: stage-timed categories (15 brazing/flange,
      // 21 nipple) deduct early; QC deducts the remainder. qty_deducted accumulates.
      // The one-off fill below ran on EVERY start, marking lines "taken" with no
      // stock moving whenever an item was flagged deducted with a line at 0 (e.g.
      // after a drawing re-upload) — a later give-back then returned stock that
      // never left. It now runs only when the column is first added (1 Oct 2026).
      const hadQtyDeducted = (await pool.query(
        `SELECT 1 FROM information_schema.columns WHERE table_name='order_item_inventory' AND column_name='qty_deducted'`)).rowCount > 0;
      await pool.query(`ALTER TABLE order_item_inventory ADD COLUMN IF NOT EXISTS qty_deducted NUMERIC DEFAULT 0`);
      if (!hadQtyDeducted) {
        await pool.query(`
          UPDATE order_item_inventory oii SET qty_deducted = oii.qty
          FROM order_items oi
          WHERE oi.id = oii.order_item_id AND oi.inventory_deducted = TRUE AND COALESCE(oii.qty_deducted,0) = 0`);
      }
      // Inventory-correction rules (owner, 1 Oct 2026 — lib/stockLedger.js):
      // each stock movement remembers its order line and what caused it, and a
      // record-only correction settles a line without taking stock (qty_waived).
      await pool.query(`ALTER TABLE inventory_transactions ADD COLUMN IF NOT EXISTS order_item_id INTEGER`);
      await pool.query(`ALTER TABLE inventory_transactions ADD COLUMN IF NOT EXISTS source TEXT`);
      await pool.query(`CREATE INDEX IF NOT EXISTS inventory_transactions_order_item ON inventory_transactions (order_item_id)`);
      await pool.query(`ALTER TABLE order_item_inventory ADD COLUMN IF NOT EXISTS qty_waived NUMERIC DEFAULT 0`);
      // The order_type CHECK predates finished_goods — recreate it. (The status
      // CHECK is recreated in the customer-query migration further below.)
      await pool.query(`ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_order_type_check`);
      await pool.query(`ALTER TABLE orders ADD CONSTRAINT orders_order_type_check CHECK (order_type = ANY (ARRAY[
        'local_he','export_he','inventory_order','io_export_he','io_local_he','finished_goods']))`);

      // ── Consolidate finished_goods: one row per base_drawing_no ──────────────
      // 1. Fill base_drawing_no by stripping trailing job-card suffix (-1, -2, etc.)
      await pool.query(`
        UPDATE finished_goods
        SET base_drawing_no = regexp_replace(drawing_no, '-[0-9]+$', '')
        WHERE drawing_no IS NOT NULL
      `);
      // 2. Re-point log entries from duplicate rows to the canonical (lowest id) row
      await pool.query(`
        UPDATE finished_goods_log fgl
        SET finished_good_id = canonical.id
        FROM (
          SELECT base_drawing_no, MIN(id) AS id
          FROM finished_goods
          WHERE base_drawing_no IS NOT NULL
          GROUP BY base_drawing_no
        ) canonical
        JOIN finished_goods fg
          ON fg.base_drawing_no = canonical.base_drawing_no AND fg.id != canonical.id
        WHERE fgl.finished_good_id = fg.id
      `);
      // 3. Aggregate qty_in + qty_available into the canonical row
      await pool.query(`
        UPDATE finished_goods fg
        SET qty_in        = totals.sum_in,
            qty_available = totals.sum_avail
        FROM (
          SELECT base_drawing_no,
                 SUM(qty_in)        AS sum_in,
                 SUM(qty_available) AS sum_avail
          FROM finished_goods
          WHERE base_drawing_no IS NOT NULL
          GROUP BY base_drawing_no
          HAVING COUNT(*) > 1
        ) totals
        WHERE fg.base_drawing_no = totals.base_drawing_no
          AND fg.id = (
            SELECT MIN(id) FROM finished_goods
            WHERE base_drawing_no = fg.base_drawing_no
          )
      `);
      // 4. Delete non-canonical duplicate rows (log entries already moved)
      await pool.query(`
        DELETE FROM finished_goods
        WHERE base_drawing_no IS NOT NULL
          AND id NOT IN (
            SELECT MIN(id) FROM finished_goods
            WHERE base_drawing_no IS NOT NULL
            GROUP BY base_drawing_no
          )
      `);
      // 5. Backfill job_card_no from reference field for old log entries created before
      //    the job_card_no column existed (reference was set to the job card number).
      //    Only update where reference actually matches a real job card.
      await pool.query(`
        UPDATE finished_goods_log fgl
        SET job_card_no = fgl.reference
        FROM job_cards jc
        WHERE fgl.movement_type = 'inward'
          AND fgl.job_card_no IS NULL
          AND fgl.reference IS NOT NULL
          AND jc.job_card_no = fgl.reference
      `);
      // Per-item drawings: link each order_drawing to a specific order item
      await pool.query(`ALTER TABLE order_drawings ADD COLUMN IF NOT EXISTS item_id INTEGER REFERENCES order_items(id) ON DELETE SET NULL`);
      // Drawing approval workflow: track review status per order (legacy — kept for fallback)
      await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS drawing_status TEXT DEFAULT NULL`);
      await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS drawing_rejection_reason TEXT DEFAULT NULL`);
      // Per-drawing approval: approve/reject each drawing individually
      await pool.query(`ALTER TABLE order_drawings ADD COLUMN IF NOT EXISTS drawing_status TEXT DEFAULT NULL`);
      await pool.query(`ALTER TABLE order_drawings ADD COLUMN IF NOT EXISTS rejection_reason TEXT DEFAULT NULL`);
      // Inventory is now selected by design at drawing-upload time and deducted when the
      // drawing is approved (not at order approval). Track per-item deduction so we never
      // double-deduct, and can restore stock if an approved drawing is reopened.
      // One-time backfill (only when the column is first created): orders that were already
      // approved under the OLD flow already had their inventory deducted at order approval —
      // mark their items as deducted so approving their pending drawings doesn't deduct again.
      {
        const colExists = await pool.query(
          `SELECT 1 FROM information_schema.columns WHERE table_name='order_items' AND column_name='inventory_deducted'`
        );
        await pool.query(`ALTER TABLE order_items ADD COLUMN IF NOT EXISTS inventory_deducted BOOLEAN DEFAULT FALSE`);
        if (colExists.rowCount === 0) {
          await pool.query(`
            UPDATE order_items oi SET inventory_deducted = TRUE
            FROM orders o
            WHERE o.id = oi.order_id AND o.status NOT IN ('pending_approval','rejected')
          `);
          console.log('Backfilled inventory_deducted=TRUE for already-approved orders');
        }
      }
      // Widen stage_no check constraint. 1–29 are the linear stages; 30+ are
      // out-of-sequence optional stages (e.g. 30 = Kharoch Process after Bending).
      await pool.query(`ALTER TABLE production_checklist DROP CONSTRAINT IF EXISTS production_checklist_stage_no_check`);
      await pool.query(`ALTER TABLE production_checklist ADD CONSTRAINT production_checklist_stage_no_check CHECK (stage_no BETWEEN 1 AND 40)`);
      // Add notes column for rework/notes per stage
      await pool.query(`ALTER TABLE production_checklist ADD COLUMN IF NOT EXISTS notes TEXT`);
      // Stage 3 (Ohms) captures the total weight of all coils produced for the job card
      await pool.query(`ALTER TABLE production_checklist ADD COLUMN IF NOT EXISTS coil_weight NUMERIC`);
      // Add unique constraint on supplier_code to prevent duplicates
      try {
        await pool.query(`ALTER TABLE suppliers ADD CONSTRAINT suppliers_supplier_code_unique UNIQUE (supplier_code)`);
      } catch (e) {
        // Constraint may already exist, ignore
        if (!e.message.includes('already exists')) console.log('Note: supplier_code unique constraint may already exist');
      }
      // Fix incorrectly auto-approved job cards: reset to qc_pending if they have no QC reports
      // A card should only be qc_approved if it actually has a QC report from the QC team.
      // Not a card that passed Product QC, or that the owner sent straight to
      // dispatch without a report (product_qc_at stamped) — this ran on every
      // restart and quietly put those back in the QC queue (owner, 15 Oct 2026).
      await pool.query(`
        UPDATE job_cards SET status = 'qc_pending'
        WHERE status = 'qc_approved'
          AND product_qc_at IS NULL
          AND id NOT IN (
            SELECT DISTINCT job_card_id FROM qc_reports
          )
          AND id IN (
            SELECT jc.id FROM job_cards jc
            JOIN production_checklist pc ON pc.job_card_id = jc.id AND pc.stage_no = 29 AND pc.done = 1
          )
      `);
      // Fix desync: if a pending hold exists but job card status is not 'on_hold', fix it
      await pool.query(`
        UPDATE job_cards SET status = 'on_hold'
        WHERE status != 'on_hold'
          AND id IN (
            SELECT DISTINCT job_card_id FROM job_card_holds WHERE status = 'pending'
          )
      `);

      await pool.query(`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS min_order_qty NUMERIC DEFAULT 0`);

      // Partial dispatch: production can request to split N units off a job card for
      // early dispatch; owner approves → a child job card (skips production, starts at
      // QC) is created and the parent qty reduces.
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS parent_job_card_id INTEGER`);

      // Link a job card to the specific order item it produces, so inventory can be
      // deducted at that item's QC / dispatch (not at drawing approval). Backfill
      // legacy cards by matching drawing number within the order.
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS order_item_id INTEGER`);
      await pool.query(`
        UPDATE job_cards jc
        SET order_item_id = oi.id
        FROM order_items oi
        WHERE jc.order_item_id IS NULL
          AND oi.order_id = jc.order_id
          AND oi.drawing_number IS NOT NULL
          AND jc.drawing_no = oi.drawing_number
      `);

      // Checklist-driven tube & spring-gauge consumption (new orders only). The flag
      // gates the whole feature so existing orders are untouched (default FALSE).
      await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS material_deduction BOOLEAN DEFAULT FALSE`);
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS tube_deducted BOOLEAN DEFAULT FALSE`);
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS coil_deducted BOOLEAN DEFAULT FALSE`);
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS tube_used_qty NUMERIC`);
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS tube_scrap_qty NUMERIC`);
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS coil_used_qty NUMERIC`);
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS coil_scrap_qty NUMERIC`);
      // Allow 'scrap' transactions (tube/coil scrap consumption) alongside the existing types.
      await pool.query(`ALTER TABLE inventory_transactions DROP CONSTRAINT IF EXISTS inventory_transactions_transaction_type_check`);
      await pool.query(`ALTER TABLE inventory_transactions ADD CONSTRAINT inventory_transactions_transaction_type_check
        CHECK (transaction_type IN ('opening_stock','purchase_in','dispatch_to_production','return_from_production','adjustment','scrap'))`);
      // Stage 6 (Filling): PVC bush + MGO powder consumption, tracked for reversal.
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS fill_deducted BOOLEAN DEFAULT FALSE`);
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS fill_pvc_qty NUMERIC`);
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS fill_mgo_qty NUMERIC`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS job_card_split_requests (
          id SERIAL PRIMARY KEY,
          job_card_id INTEGER NOT NULL REFERENCES job_cards(id),
          qty INTEGER NOT NULL,
          reason TEXT,
          status TEXT DEFAULT 'pending',
          child_job_card_id INTEGER REFERENCES job_cards(id),
          rejection_reason TEXT,
          created_by INTEGER REFERENCES users(id),
          approved_by INTEGER REFERENCES users(id),
          approved_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ DEFAULT NOW()
        )`);

      // A PO priced above the agreed/last rate needs owner approval before it can be sent.
      await pool.query(`ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS rate_increase_pending BOOLEAN DEFAULT FALSE`);
      await pool.query(`ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS rate_increase_approved_by INTEGER`);
      await pool.query(`ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS rate_increase_approved_at TIMESTAMPTZ`);

      // Post-approval PO flow: invoice captured at "Received", then per-item QC
      // (material image + weight of 10 pcs) before stock is added.
      await pool.query(`ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS invoice_file TEXT`);
      await pool.query(`ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS invoice_original_name TEXT`);
      await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS qc_status TEXT`);
      await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS qc_weight_10 NUMERIC`);
      await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS qc_image_file TEXT`);
      await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS qc_image_name TEXT`);
      await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS qc_observations TEXT`);
      await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS qc_rejection_reason TEXT`);
      await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS qc_by INTEGER`);
      await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS qc_at TIMESTAMPTZ`);
      // QC records the actual quantity received; only that qty is added to stock.
      await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS qc_received_qty NUMERIC`);
      // Purchase QC can approve part of an item's qty and reject the rest:
      // qc_status gains 'partial', the rejected qty is tracked, every rejection
      // (full or partial) carries photos, and each rejection spawns a pending
      // debit note for accounts to raise against the supplier.
      await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS qc_rejected_qty NUMERIC`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS purchase_item_rejection_photos (
          id SERIAL PRIMARY KEY,
          item_id INTEGER NOT NULL REFERENCES purchase_order_items(id) ON DELETE CASCADE,
          file_path TEXT NOT NULL,
          original_name TEXT,
          created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS purchase_debit_notes (
          id SERIAL PRIMARY KEY,
          po_id INTEGER NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
          po_item_id INTEGER REFERENCES purchase_order_items(id) ON DELETE SET NULL,
          rejected_qty NUMERIC NOT NULL,
          suggested_amount NUMERIC,
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','raised')),
          note_no TEXT,
          amount NUMERIC,
          notes TEXT,
          file_path TEXT,
          original_name TEXT,
          raised_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          raised_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_pdn_po ON purchase_debit_notes(po_id)`);
      // Receiving is per item, each with its own invoice; then per-item QC.
      await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS received BOOLEAN DEFAULT FALSE`);
      await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS received_at TIMESTAMPTZ`);
      await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS invoice_file TEXT`);
      await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS invoice_original_name TEXT`);
      // Costs known only at receipt: transport + any other cost (with a reason).
      await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS receive_transport_cost NUMERIC`);
      await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS receive_other_cost NUMERIC`);
      await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS receive_other_cost_reason TEXT`);
      // Split transport at receive: main vehicle freight (→ Unpaid Bank, owner pays)
      // and local dock→unit transport (→ Cash), each with its own transporter name.
      await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS receive_transport_paid_to TEXT`);
      await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS receive_local_transport_cost NUMERIC`);
      await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS receive_local_transport_paid_to TEXT`);

      // ── Plating transport tracking ──────────────────────────────────────────
      // Order items with Nickel Plating / Electropolish are sent out to a plating
      // vendor and come back. Each "trip" is one transport bill (Cash) shared by
      // the items in it; per-item share = cost / item-count. order_items.plating_status
      // tracks each item's current leg (out_for_plating / returned).
      await pool.query(`ALTER TABLE order_items ADD COLUMN IF NOT EXISTS plating_status TEXT`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS plating_trips (
          id SERIAL PRIMARY KEY,
          direction TEXT NOT NULL CHECK (direction IN ('sent','returned')),
          vendor TEXT,
          paid_to TEXT,
          transport_cost NUMERIC NOT NULL CHECK (transport_cost >= 0),
          trip_date DATE NOT NULL,
          notes TEXT,
          petty_cash_entry_id INTEGER REFERENCES petty_cash_entries(id) ON DELETE SET NULL,
          created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS plating_trip_items (
          id SERIAL PRIMARY KEY,
          trip_id INTEGER NOT NULL REFERENCES plating_trips(id) ON DELETE CASCADE,
          order_item_id INTEGER NOT NULL REFERENCES order_items(id) ON DELETE CASCADE
        )`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_plating_trip_items_trip ON plating_trip_items(trip_id)`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_plating_trip_items_item ON plating_trip_items(order_item_id)`);
      // One-off: ORD-065-26's flange item was physically at the plating vendor
      // before this tracking existed — mark it out_for_plating so its return can
      // be recorded. NULL guard = runs once; after the return it stays 'returned'.
      await pool.query(`
        UPDATE order_items oi SET plating_status='out_for_plating'
        FROM orders o WHERE o.id = oi.order_id AND o.order_code='ORD-065-26'
          AND oi.plating_instructions ILIKE '%nickle%' AND oi.plating_status IS NULL`);
      // One-off: P PHE 05's single ₹480 freight bill also posted three duplicate
      // Unpaid-Bank ledger entries (one per received item). Keep the earliest
      // (relabelled), delete the rest — only while still unpaid, so a paid row
      // is never touched. Idempotent: one row left → nothing more to delete.
      await pool.query(`
        DELETE FROM petty_cash_entries
         WHERE category='Purchase Transport' AND payment_method='unpaid_bank'
           AND amount=480 AND description LIKE 'Main vehicle transport%P PHE 05%'
           AND id NOT IN (
             SELECT MIN(id) FROM petty_cash_entries
              WHERE category='Purchase Transport' AND payment_method='unpaid_bank'
                AND amount=480 AND description LIKE 'Main vehicle transport%P PHE 05%')`);
      await pool.query(`
        UPDATE petty_cash_entries
           SET description='Main vehicle transport — P PHE 05 (3 items)'
         WHERE category='Purchase Transport' AND amount=480
           AND description LIKE 'Main vehicle transport%P PHE 05%(MS Flange Cap%'`);
      // One-off: the July run was APPROVED before Gayaji's 1 leave credit was
      // applied, freezing her at ₹22,452 (7 charged absences). Owner-confirmed
      // figures: credit 1 → 6 charged → ded ₹5,613 → total ₹23,387. Fix the
      // frozen line, the posted (still-unpaid) Salary entry, and post the
      // 'used' ledger row approval would have written. Guarded on the old
      // values + her entry being unpaid → runs once, never touches paid money.
      {
        const gl = await pool.query(`
          SELECT pl.id FROM payroll_lines pl
            JOIN payroll_runs r ON r.id = pl.run_id
            JOIN employees e ON e.id = pl.employee_id
           WHERE r.month='2026-07' AND e.name='Gayaji'
             AND COALESCE(pl.leave_credit_used,0)=0 AND ROUND(pl.total_payable)=22452 LIMIT 1`);
        if (gl.rows.length) {
          const lineId = gl.rows[0].id;
          const sal = await pool.query(
            `SELECT id FROM petty_cash_entries
              WHERE payroll_line_id=$1 AND payment_method='unpaid_bank' AND amount=22452 LIMIT 1`, [lineId]);
          if (sal.rows.length) {
            await pool.query(`
              UPDATE payroll_lines SET leave_credit_used=1, absent_deduction=5613,
                base_pay=23387, total_payable=23387 WHERE id=$1`, [lineId]);
            await pool.query('UPDATE petty_cash_entries SET amount=23387 WHERE id=$1', [sal.rows[0].id]);
            await pool.query(`
              INSERT INTO employee_leave_ledger (employee_id, delta, reason, payroll_run_id, notes)
              SELECT pl.employee_id, -1, 'used', pl.run_id, 'Used in 2026-07 (applied post-approval)'
                FROM payroll_lines pl WHERE pl.id=$1`, [lineId]);
          }
        }
      }
      // One-off: restore the accidentally-deleted 05-Aug Sampling entry (id 66,
      // SS Plate ₹3,540 paid_bank, SHIVAKSH LASER TECH INDUSTRIES) and its
      // cascade-deleted pending sample (id 2). Receipt already re-uploaded to
      // storage. Original ids/timestamps preserved; NOT-EXISTS guards → runs once.
      await pool.query(`
        INSERT INTO petty_cash_entries (id, entry_date, entry_type, category, description, paid_to, amount,
          receipt_file, receipt_original_name, created_by, created_at, affects_cash, payment_method)
        SELECT 66, '2026-08-05', 'expense', 'Sampling', NULL, 'SHIVAKSH LASER TECH INDUSTRIES', 3540,
          'petty-cash/1785924014652_SS_PLATE_.jpeg', 'SS PLATE .jpeg', 3, '2026-08-05 10:00:15.874453+00', TRUE, 'paid_bank'
        WHERE NOT EXISTS (SELECT 1 FROM petty_cash_entries WHERE id = 66)`);
      await pool.query(`
        INSERT INTO petty_cash_samples (id, entry_id, supplier_name, item_name, category, unit, sample_qty,
          sample_cost, status, created_by, created_at)
        SELECT 2, 66, 'SHIVAKSH LASER TECH INDUSTRIES', 'SS Plate', 'ss Plate', 'Pcs', 6,
          3540, 'pending', 3, '2026-08-05 10:00:15.874453+00'
        WHERE EXISTS (SELECT 1 FROM petty_cash_entries WHERE id = 66)
          AND NOT EXISTS (SELECT 1 FROM petty_cash_samples WHERE id = 2)`);
      // One-off: reverse the 10-Aug ₹3,100 Plating Transportation entry (porter,
      // 1 item sent). Removes the trip + its ledger entry and reverts the item's
      // plating_status to whatever its previous trip left it in — the same
      // unwind the delete endpoint now performs. Guarded → runs once.
      {
        const ent = await pool.query(
          `SELECT id FROM petty_cash_entries
            WHERE entry_date='2026-08-10' AND category='Plating Transportation'
              AND amount=3100 AND TRIM(paid_to)='porter' LIMIT 1`);
        if (ent.rows.length) {
          const entryId = ent.rows[0].id;
          const trips = await pool.query('SELECT id FROM plating_trips WHERE petty_cash_entry_id=$1', [entryId]);
          for (const trip of trips.rows) {
            const tItems = await pool.query('SELECT order_item_id FROM plating_trip_items WHERE trip_id=$1', [trip.id]);
            for (const ti of tItems.rows) {
              const prev = await pool.query(
                `SELECT pt.direction FROM plating_trip_items pti
                   JOIN plating_trips pt ON pt.id = pti.trip_id
                  WHERE pti.order_item_id=$1 AND pt.id <> $2
                  ORDER BY pt.id DESC LIMIT 1`, [ti.order_item_id, trip.id]);
              const status = prev.rows.length ? (prev.rows[0].direction === 'sent' ? 'out_for_plating' : 'returned') : null;
              await pool.query('UPDATE order_items SET plating_status=$1 WHERE id=$2', [status, ti.order_item_id]);
            }
            await pool.query('DELETE FROM plating_trips WHERE id=$1', [trip.id]);
          }
          await pool.query('DELETE FROM petty_cash_entries WHERE id=$1', [entryId]);
        }
      }
      // One-off: the 07-Aug ₹3,000 Machinery entry was booked to payee "lathe
      // repair"; owner renamed the payee to "Gayatri Guddu Bhai". Add the
      // company (Machinery payees come from petty_cash_companies) and repoint
      // the entry. Idempotent: the old paid_to guard stops re-runs.
      await pool.query(
        `INSERT INTO petty_cash_companies (name) VALUES ('Gayatri Guddu Bhai') ON CONFLICT DO NOTHING`);
      await pool.query(`
        UPDATE petty_cash_entries SET paid_to='Gayatri Guddu Bhai'
         WHERE category='Machinery' AND entry_date='2026-08-07'
           AND amount=3000 AND TRIM(paid_to)='lathe repair'`);
      // One-off: two 05-Aug Office Expenses were entered as Unpaid Bank but a
      // category-browsing quirk stomped the method to Cash (Canteen TDS ₹7,917
      // + umiya zerox ₹10,966 → cash went ₹−18,183). Convert them to
      // unpaid_bank so the owner pays them from the bank as intended.
      // Idempotent: the method='cash' guard stops re-runs.
      await pool.query(`
        UPDATE petty_cash_entries SET payment_method='unpaid_bank', affects_cash=FALSE
         WHERE entry_date='2026-08-05' AND category='Office Expense'
           AND entry_type='expense' AND payment_method='cash'
           AND ((paid_to ILIKE 'tds' AND amount=7917) OR (paid_to ILIKE 'umiya%zerox' AND amount=10966))`);
      // ── Kotak reconciliation, 23 Jul – 12 Aug 2026 ────────────────────────
      // Tallied line by line against the Kotak statement (a/c XX5595). Each
      // fix below is guarded on the wrong value still being present, so it
      // applies once and never re-runs.
      {
        const bank = await pool.query("SELECT id, name FROM bank_accounts WHERE lower(name) IN ('kotak','kalupur')");
        const idOf = (n) => (bank.rows.find(b => b.name.toLowerCase() === n) || {}).id || null;
        const kotak = idOf('kotak'), kalupur = idOf('kalupur');
        if (kotak && kalupur) {
          // 1. Four payments were entered as round rupees; the bank took paise.
          const paise = [
            ['%zoho%', 7858, 7858.80], ['%ugvcl%', 8184, 8184.18],
            ['%indeed%', 6659, 6659.26], ['%google%workspace%', 5628, 5628.79],
          ];
          for (const [payee, was, is] of paise) {
            await pool.query(
              `UPDATE petty_cash_entries SET amount=$1
                WHERE payment_method='paid_bank' AND amount=$2 AND paid_to ILIKE $3`, [is, was, payee]);
          }
          // 2. The ₹4,860 tea expense went out of Kalupur, not Kotak.
          await pool.query(
            `UPDATE petty_cash_entries SET bank_account_id=$1
              WHERE payment_method='paid_bank' AND amount=4860 AND paid_to ILIKE 'bharat bhai tea'
                AND bank_account_id IS DISTINCT FROM $1`, [kalupur]);
          // 2b. The 23-Jul "Bank KCC" opening of ₹5,762.45 was never money in
          //     Kalupur — it was a loan-recovery figure entered as a credit.
          //     Kalupur genuinely opened at ₹0.00; deleting this lands the
          //     account on ₹6,043.45, its real balance (owner-confirmed).
          await pool.query(
            `DELETE FROM petty_cash_entries
              WHERE payment_method='paid_bank' AND entry_type='top_up' AND amount=5762.45
                AND TRIM(COALESCE(description,'')) ILIKE 'bank kcc'`);
          // 3. The ₹150 purchase transport was added into an invoice, never
          //    paid separately — it is not on any bank statement.
          await pool.query(
            `DELETE FROM petty_cash_entries
              WHERE payment_method='paid_bank' AND amount=150 AND category='Purchase Transport'
                AND paid_to ILIKE 'added in invoice'`);
          // 4. Two Kotak → Kalupur transfers were never recorded. Each posts as
          //    a linked pair (Kotak down, Kalupur up) — the same shape the new
          //    Bank Transfer category creates.
          for (const [date, amt] of [['2026-08-03', 150000], ['2026-08-10', 2500]]) {
            const seen = await pool.query(
              `SELECT 1 FROM petty_cash_entries WHERE category='Bank Transfer'
                AND entry_date=$1 AND amount=$2 AND entry_type='expense'`, [date, amt]);
            if (seen.rows.length) continue;
            const out = await pool.query(
              `INSERT INTO petty_cash_entries (entry_date, entry_type, category, description, paid_to, amount,
                 payment_method, affects_cash, bank_account_id, created_by)
               VALUES ($1,'expense','Bank Transfer','Transferred to Kalupur','Kalupur',$2,'paid_bank',TRUE,$3,
                 (SELECT id FROM users WHERE role='owner' ORDER BY id LIMIT 1)) RETURNING id`,
              [date, amt, kotak]);
            await pool.query(
              `INSERT INTO petty_cash_entries (entry_date, entry_type, category, description, paid_to, amount,
                 payment_method, affects_cash, transfer_entry_id, bank_account_id, created_by)
               VALUES ($1,'top_up',NULL,'Transferred from Kotak',NULL,$2,'paid_bank',TRUE,$3,$4,
                 (SELECT id FROM users WHERE role='owner' ORDER BY id LIMIT 1))`,
              [date, amt, out.rows[0].id, kalupur]);
          }
        }
      }
      // Samples gained a step: the owner approves (sign-off only), then
      // Accounts add the item + supplier to inventory. Widen the status check
      // for 'awaiting_inventory'. Drop-then-add keeps this idempotent.
      await pool.query(`
        DO $$
        DECLARE c text;
        BEGIN
          SELECT conname INTO c FROM pg_constraint
           WHERE conrelid='petty_cash_samples'::regclass AND contype='c'
             AND pg_get_constraintdef(oid) ILIKE '%status%' LIMIT 1;
          IF c IS NOT NULL THEN EXECUTE format('ALTER TABLE petty_cash_samples DROP CONSTRAINT %I', c); END IF;
          ALTER TABLE petty_cash_samples ADD CONSTRAINT petty_cash_samples_status_check
            CHECK (status IN ('pending','awaiting_inventory','approved','rejected'));
        END $$;`);
      // Inventory categories are free text, and a stray trailing space made
      // "Pocket " a second category that looks identical to "Pocket" in every
      // filter and grouping. Trim them all so same-named categories merge into
      // one. Idempotent — after the first run nothing matches.
      await pool.query(`UPDATE inventory_items SET category = TRIM(category)
                         WHERE category IS NOT NULL AND category <> TRIM(category)`);
      // Brazing rings are bought by weight but consumed one ring at a time, so
      // they must be STOCKED in pieces for BOMs and job cards to work. 11mm was
      // defined in kgs while 8mm was already in pcs — owner confirmed both
      // should be pieces. Guarded on the wrong unit still being there.
      await pool.query(`
        UPDATE inventory_items SET unit='pcs'
         WHERE item_code='BRZ-11' AND lower(trim(unit)) IN ('kg','kgs')`);
      // An Account-Statement entry can carry more than one document — the
      // payment proof AND the supplier's tax invoice, say. The original
      // receipt_file stays as the primary; these are additional.
      await pool.query(`
        CREATE TABLE IF NOT EXISTS petty_cash_attachments (
          id SERIAL PRIMARY KEY,
          entry_id INTEGER NOT NULL REFERENCES petty_cash_entries(id) ON DELETE CASCADE,
          file_path TEXT NOT NULL,
          original_name TEXT,
          label TEXT,
          uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_pc_attach_entry ON petty_cash_attachments(entry_id)`);
      // Receiving takes two documents: the supplier's invoice (already stored)
      // and the PO copy that came with the goods.
      await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS po_doc_file TEXT`);
      await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS po_doc_original_name TEXT`);
      // Over-receipt: more arriving than was ordered needs the owner's sign-off
      // before it can pass QC into stock, since it increases what is payable.
      await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS over_qty_pending NUMERIC`);
      await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS over_qty_approved_by INTEGER REFERENCES users(id) ON DELETE SET NULL`);
      await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS over_qty_approved_at TIMESTAMPTZ`);
      // The supplier's bill, read from the invoice at receipt (owner, 2 Oct
      // 2026): the PO and its payment follow the bill, stock follows QC's count.
      await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS billed_qty NUMERIC`);
      await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS invoice_no TEXT`);
      await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS invoice_date DATE`);
      // The bill's packaging & forwarding as confirmed with this line (the
      // whole invoice's figure). The PO's P&F is derived as ONE figure per
      // invoice, so re-sending the same bill never adds it twice.
      await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS billed_pf NUMERIC`);
      // What a receive overwrote on the line, read back by un-receive.
      await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS receive_undo JSONB`);
      // The PO's own P&F/GST before the first bill was recorded on it — kept
      // for POs partly received before bills were read, and for un-receive.
      await pool.query(`ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS pf_before_bills NUMERIC`);
      await pool.query(`ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS gst_before_bills NUMERIC`);
      {
        // One-off: the five lines the owner corrected by hand on 2 Oct 2026
        // (bill ≠ arrived) had the billed figure written into qc_received_qty
        // because billed_qty did not exist yet. Put the bill in billed_qty and
        // the real count back in qc_received_qty; the payable is unchanged
        // (Payments Due now reads billed_qty first). Runs once.
        const done = await pool.query(`SELECT 1 FROM app_flags WHERE key='po_billed_qty_backfill_v1'`);
        if (!done.rows.length) {
          const fix = [[16, 1088, 1180], [22, 14000, 14176], [23, 2910, 2995], [53, 6000, 6007], [55, 0.5, 0.501]];
          for (const [id, billedQty, arrived] of fix) {
            await pool.query(
              `UPDATE purchase_order_items SET billed_qty=$2, qc_received_qty=$3
                WHERE id=$1 AND billed_qty IS NULL AND qty=$2 AND qc_received_qty=$2`, [id, billedQty, arrived]);
          }
          await pool.query(`INSERT INTO app_flags (key) VALUES ('po_billed_qty_backfill_v1') ON CONFLICT DO NOTHING`);
        }
      }
      // When a stage's rejection was first entered (owner, 3 Oct 2026). Set once,
      // when the rejection goes from none to some, so un-ticking, re-ticking or a
      // QC send-back never moves a rejection into another month. Rejections
      // already in the app take the date the monthly report used for them.
      await pool.query(`ALTER TABLE production_checklist ADD COLUMN IF NOT EXISTS rejection_entered_at TIMESTAMPTZ`);
      {
        const done = await pool.query(`SELECT 1 FROM app_flags WHERE key='rejection_entered_at_backfill_v1'`);
        if (!done.rows.length) {
          await pool.query(
            `UPDATE production_checklist SET rejection_entered_at = COALESCE(done_at, updated_at)
              WHERE rejection_qty > 0 AND rejection_entered_at IS NULL`);
          await pool.query(`INSERT INTO app_flags (key) VALUES ('rejection_entered_at_backfill_v1') ON CONFLICT DO NOTHING`);
        }
      }
      {
        // Owner-confirmed correction: four items were QC-accepted ABOVE the
        // ordered quantity before the gate existed, so their PO lines still
        // read the ordered figure while stock and the payable followed the
        // larger accepted one. Bring the lines up to what was actually
        // received and recompute those POs' totals so each document agrees
        // with what is owed. Guarded — after this nothing matches.
        // A line carrying the supplier's bill is EXCLUDED: its qty is the
        // billed figure and a larger QC count is free stock by design (owner,
        // 2 Oct 2026), not an error to correct.
        const { rows: over } = await pool.query(`
          SELECT id, po_id, rate::float AS rate, qc_received_qty::float AS accepted
            FROM purchase_order_items
           WHERE qc_received_qty IS NOT NULL AND qc_received_qty > qty AND billed_qty IS NULL`);
        const touched = new Set();
        for (const it of over) {
          await pool.query('UPDATE purchase_order_items SET qty=$1, amount=$2 WHERE id=$3',
            [it.accepted, Math.round(it.accepted * (it.rate || 0) * 100) / 100, it.id]);
          touched.add(it.po_id);
        }
        for (const poId of touched) {
          const { rows: [po] } = await pool.query(
            'SELECT transport_charges::float AS tc, igst_percent::float AS igst FROM purchase_orders WHERE id=$1', [poId]);
          const { rows: [sum] } = await pool.query(
            'SELECT COALESCE(SUM(amount),0)::float AS s FROM purchase_order_items WHERE po_id=$1', [poId]);
          const subtotal = sum.s + (po.tc || 0);
          const igstAmount = Math.round(subtotal * ((po.igst || 0) / 100) * 100) / 100;
          const before = Math.round((subtotal + igstAmount) * 100) / 100;
          const grand = Math.round(before);
          await pool.query(
            'UPDATE purchase_orders SET subtotal=$1, igst_amount=$2, round_off=$3, grand_total=$4 WHERE id=$5',
            [subtotal, igstAmount, Math.round((grand - before) * 100) / 100, grand, poId]);
        }
      }
      // Partial receipts: a delivery short of the ordered quantity splits the PO
      // line — the arrived qty is received now, the balance stays open as a
      // sibling line. split_from_item_id links a balance line back to the line
      // it came off; short_closed marks a balance the supplier never delivered.
      await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS split_from_item_id INTEGER REFERENCES purchase_order_items(id) ON DELETE SET NULL`);
      await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS short_closed BOOLEAN NOT NULL DEFAULT FALSE`);
      await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS short_close_reason TEXT`);
      // Purchase orders round the payable to the nearest rupee like a supplier
      // bill does, keeping the difference so the printed PO still adds up.
      // Existing POs are deliberately NOT rounded: they have already been
      // printed and sent, and rewriting a total someone holds on paper is worse
      // than a stray 40 paise. They keep round_off 0 and render exactly as
      // before (the Round Off line only appears when it is non-zero).
      await pool.query(`ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS round_off DOUBLE PRECISION DEFAULT 0`);
      // Bank accounts: the company runs two (Kotak + Kalupur), but the ledger
      // kept ONE combined Bank balance, so neither could be reconciled against
      // its own statement. Every bank entry now carries the account it moved
      // through. Owner-managed rows, not a hardcoded list.
      await pool.query(`
        CREATE TABLE IF NOT EXISTS bank_accounts (
          id SERIAL PRIMARY KEY,
          name TEXT NOT NULL,
          is_primary BOOLEAN NOT NULL DEFAULT FALSE,
          active BOOLEAN NOT NULL DEFAULT TRUE,
          created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
      await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS uniq_bank_account ON bank_accounts(lower(name))`);
      await pool.query(`INSERT INTO bank_accounts (name, is_primary) VALUES ('Kotak', TRUE) ON CONFLICT DO NOTHING`);
      await pool.query(`INSERT INTO bank_accounts (name, is_primary) VALUES ('Kalupur', FALSE) ON CONFLICT DO NOTHING`);
      await pool.query(`ALTER TABLE petty_cash_entries ADD COLUMN IF NOT EXISTS bank_account_id INTEGER REFERENCES bank_accounts(id) ON DELETE SET NULL`);
      // Paid On (owner, 30 Sep 2026): the day the money actually left or reached
      // the bank. A bill is entered on its own date and often paid days later;
      // the bank ledgers run on this so they line up with the bank statement.
      // NULL means "same as the entry date", so every existing entry keeps
      // exactly the balance it had.
      await pool.query(`ALTER TABLE petty_cash_entries ADD COLUMN IF NOT EXISTS paid_on DATE`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_pce_bank_account ON petty_cash_entries(bank_account_id)`);
      {
        // One-time backfill: every existing bank entry is Kotak except the
        // 22-Jul "Bank KCC" opening, which IS the Kalupur balance. Verified by
        // reconciliation — the app's July total ties to Kotak's 31-Jul closing
        // plus that KCC opening, to ₹0.80. Guarded on nothing being tagged yet,
        // so it never re-runs and never overwrites the owner's own tagging.
        const { rows: done } = await pool.query(
          `SELECT COUNT(*)::int AS n FROM petty_cash_entries WHERE bank_account_id IS NOT NULL`);
        if (done[0].n === 0) {
          const { rows: accts } = await pool.query(`SELECT id, name FROM bank_accounts`);
          const idOf = (n) => (accts.find(a => a.name.toLowerCase() === n) || {}).id || null;
          const kotak = idOf('kotak'), kalupur = idOf('kalupur');
          if (kotak) {
            await pool.query(
              `UPDATE petty_cash_entries SET bank_account_id=$1
                WHERE payment_method='paid_bank' AND bank_account_id IS NULL`, [kotak]);
          }
          if (kalupur) {
            await pool.query(
              `UPDATE petty_cash_entries SET bank_account_id=$1
                WHERE payment_method='paid_bank' AND TRIM(COALESCE(description,'')) ILIKE 'bank kcc'`, [kalupur]);
          }
        }
      }
      // Owner-confirmed correction to that backfill: the 05-Aug ₹1,41,596.55
      // loan repayment went out of the KALUPUR account, not Kotak. (The 06-Aug
      // ₹3,000 Machinery entry is Kotak, which the backfill already gets right.)
      // Runs AFTER the backfill — doing it before would leave a tagged row and
      // trip the backfill's "nothing tagged yet" guard. Idempotent: it only
      // touches the row while it is still on the wrong account.
      await pool.query(`
        UPDATE petty_cash_entries
           SET bank_account_id = (SELECT id FROM bank_accounts WHERE lower(name)='kalupur')
         WHERE payment_method='paid_bank' AND amount=141596.55
           AND TRIM(COALESCE(paid_to,'')) ILIKE 'Kalupur Loan Account'
           AND bank_account_id IS DISTINCT FROM (SELECT id FROM bank_accounts WHERE lower(name)='kalupur')`);
      // One-off (only while the 2026-07 run is unapproved): the last-saved July
      // payroll is FINAL and late cuts are waived for this month. Zero the
      // stored cut minutes + deduction (so any later Save/approve recompute
      // also yields no cut) and give the amount back on each line's total.
      // Late-day counts stay for information. Future months keep the rule.
      {
        const run = await pool.query(
          `SELECT id FROM payroll_runs WHERE month='2026-07' AND status IN ('draft','submitted') LIMIT 1`);
        if (run.rows.length) {
          await pool.query(`
            UPDATE payroll_lines SET
              total_payable    = COALESCE(total_payable, 0) + COALESCE(late_deduction, 0),
              late_deduction   = 0,
              late_cut_minutes = 0
            WHERE run_id = $1
              AND (COALESCE(late_deduction, 0) > 0 OR COALESCE(late_cut_minutes, 0) > 0)`,
            [run.rows[0].id]);
        }
      }
      // One-off (only while the 2026-07 run is unapproved): owner-final July
      // leave AVAILABILITY (before this month's usage) — Gayaji 2, Ajay 6,
      // Nayan Bhai 10. ONLY the leave ledger moves: carried is set so that with
      // each line's CURRENT accrual (+1 admin / +2 production) and sick credit
      // the run reads exactly the target. Also rounds the run's stored totals to
      // whole rupees so the grid ties out with the payments posted at approval.
      {
        const run = await pool.query(
          `SELECT id FROM payroll_runs WHERE month='2026-07' AND status IN ('draft','submitted') LIMIT 1`);
        if (run.rows.length) {
          const runId = run.rows[0].id;
          // Round EVERY money field on unapproved runs to the whole rupee and
          // rebuild the total from those rounded parts, matching computeLine —
          // so each row adds up by hand. Idempotent (rounding an integer is a
          // no-op), and it self-heals any run created before this rule.
          await pool.query(`
            UPDATE payroll_lines pl SET
              base_pay          = ROUND(COALESCE(pl.base_pay, 0)),
              ot_amount         = ROUND(COALESCE(pl.ot_amount, 0)),
              absent_deduction  = ROUND(COALESCE(pl.absent_deduction, 0)),
              holiday_pay       = ROUND(COALESCE(pl.holiday_pay, 0)),
              late_deduction    = ROUND(COALESCE(pl.late_deduction, 0)),
              petrol            = ROUND(COALESCE(pl.petrol, 0)),
              advance_deduction = ROUND(COALESCE(pl.advance_deduction, 0)),
              total_payable     = CASE WHEN pl.worker_group = 'labour'
                THEN ROUND(COALESCE(pl.base_pay,0)) + ROUND(COALESCE(pl.ot_amount,0))
                     + ROUND(COALESCE(pl.holiday_pay,0)) - ROUND(COALESCE(pl.advance_deduction,0))
                     - ROUND(COALESCE(pl.late_deduction,0))
                ELSE ROUND(COALESCE(pl.monthly_salary,0)) - ROUND(COALESCE(pl.absent_deduction,0))
                     + ROUND(COALESCE(pl.ot_amount,0)) + ROUND(COALESCE(pl.petrol,0))
                     - ROUND(COALESCE(pl.advance_deduction,0)) - ROUND(COALESCE(pl.late_deduction,0))
              END
            FROM payroll_runs r
            WHERE r.id = pl.run_id AND r.status IN ('draft','submitted')`);
          const ACCRUAL = { fixed_admin: 1, fixed_production: 2 };
          const targets = [
            // Owner's targets are the balance REMAINING AFTER this run:
            // Gayaji 1, Ajay 6, Nayan 8. Approval posts +accrual +sick −used, so
            //   after = carried + accrual + sick − used.
            // Gayaji: 0 + 1 + 1 − 1 = 1 ✓ (avail 2, uses 1)
            // Ajay:   4 + 1 + 1 − 0 = 6 ✓ (avail 6, uses 0)
            // Nayan:  6 + 2 + 0 − 0 = 8 ✓ — carried reduced by 2 (owner's call)
            //   in place of the 2 accrued credits he spent on late days, which
            //   the system can't consume (credits only offset recorded absences).
            { name: 'Gayaji', avail: 2 },
            { name: 'Ajay', avail: 6 },
            { name: 'Nayan Bhai', avail: 8 },
          ];
          // Owner: Gayaji uses 1 leave credit this month (2 available → 1 left).
          // Credits offset an absence, so her charged absences drop by 1 and the
          // line's money fields are recomputed on the ÷31 basis. (Nayan's 2
          // credits are NOT set: he has 0 recorded absences and the save/approve
          // paths clamp credits to absent days, so they would be dropped.)
          {
            const g = await pool.query(`SELECT id FROM employees WHERE name='Gayaji' LIMIT 1`);
            if (g.rows.length) {
              const gl = await pool.query(
                'SELECT * FROM payroll_lines WHERE run_id=$1 AND employee_id=$2 LIMIT 1', [runId, g.rows[0].id]);
              const l = gl.rows[0];
              if (l && Number(l.leave_credit_used || 0) === 0 && Number(l.absent_days || 0) >= 1) {
                const holQ = await pool.query(
                  `SELECT COUNT(*)::int AS n FROM holidays WHERE paid=TRUE AND to_char(holiday_date,'YYYY-MM')='2026-07'`);
                const holidays = Number(holQ.rows[0]?.n || 0);
                const salary = Number(l.monthly_salary || 0);
                const perDay = salary / 31;
                const otDiv = 8; // admin
                const charged = Math.max(Math.max(Number(l.absent_days || 0) - holidays, 0) - 1, 0);
                // Whole rupees throughout, total built from the rounded parts.
                const absentDed = Math.round(perDay * charged);
                const otAmt = Math.round((perDay / otDiv) * Number(l.ot_hours || 0));
                const lateDed = Math.round((Number(l.late_cut_minutes || 0) / 60) * (perDay / otDiv));
                const pet = Math.round(Number(l.petrol || 0));
                const adv = Math.round(Number(l.advance_deduction || 0));
                const total = Math.round(salary) - absentDed + otAmt + pet - adv - lateDed;
                await pool.query(
                  `UPDATE payroll_lines SET leave_credit_used=1, base_pay=$1, absent_deduction=$2,
                     ot_amount=$3, late_deduction=$4, petrol=$5, advance_deduction=$6, total_payable=$7 WHERE id=$8`,
                  [Math.round(salary) - absentDed, absentDed, otAmt, lateDed, pet, adv, total, l.id]);
              }
            }
          }
          for (const t of targets) {
            const emp = await pool.query('SELECT id, worker_group FROM employees WHERE name=$1 LIMIT 1', [t.name]);
            if (!emp.rows.length) continue;
            const empId = emp.rows[0].id;
            const accrual = ACCRUAL[emp.rows[0].worker_group] || 0;
            const line = await pool.query(
              `SELECT COALESCE(sick_credit_earned,0) AS sick, COALESCE(leave_credit_used,0) AS used
                 FROM payroll_lines WHERE run_id=$1 AND employee_id=$2 LIMIT 1`, [runId, empId]);
            const sick = Number(line.rows[0]?.sick || 0);
            const used = Number(line.rows[0]?.used || 0);
            // "Available" now excludes this month's usage, so no +used term.
            const targetCarried = t.avail - accrual - sick;
            const bal = await pool.query(
              'SELECT COALESCE(SUM(delta),0) AS b FROM employee_leave_ledger WHERE employee_id=$1', [empId]);
            const delta = targetCarried - Number(bal.rows[0].b);
            if (delta !== 0) {
              await pool.query(
                `INSERT INTO employee_leave_ledger (employee_id, delta, reason, notes)
                 VALUES ($1,$2,'manual','Owner-set: July Leaves Avail. = ' || $3)`,
                [empId, delta, String(t.avail)]);
            }
          }
        }
      }
      // One-off (while 2026-07 unapproved): owner switched admin & production-
      // with-leave to a days-in-month basis INCLUDING July (÷31). Recompute the
      // divisor-driven money fields on those July lines; attendance, leaves and
      // the late-cut waiver (late_cut_minutes = 0) are untouched. Deterministic
      // → safe to re-run.
      {
        const run = await pool.query(
          `SELECT id FROM payroll_runs WHERE month='2026-07' AND status IN ('draft','submitted') LIMIT 1`);
        if (run.rows.length) {
          const runId = run.rows[0].id;
          const hol = await pool.query(
            `SELECT COUNT(*)::int AS n FROM holidays WHERE paid=TRUE AND to_char(holiday_date,'YYYY-MM')='2026-07'`);
          const holidays = Number(hol.rows[0]?.n || 0);
          const lines = await pool.query(
            `SELECT * FROM payroll_lines WHERE run_id=$1 AND worker_group IN ('fixed_admin','fixed_production','fixed_production_nl')`, [runId]);
          const r2m = (n) => Math.round(Number(n || 0) * 100) / 100;
          for (const l of lines.rows) {
            const salary = Number(l.monthly_salary || 0);
            const perDay = salary / 31;
            const otDiv = l.worker_group === 'fixed_admin' ? 8 : 10;
            const deductible = Math.max(Number(l.absent_days || 0) - holidays, 0);
            const charged = Math.max(deductible - Number(l.leave_credit_used || 0), 0);
            const absentDed = r2m(perDay * charged);
            const otAmt = r2m((perDay / otDiv) * Number(l.ot_hours || 0));
            const lateDed = r2m((Number(l.late_cut_minutes || 0) / 60) * (perDay / otDiv));
            const total = r2m(salary - absentDed + otAmt + Number(l.petrol || 0) - Number(l.advance_deduction || 0) - lateDed);
            await pool.query(
              `UPDATE payroll_lines SET daily_rate=$1, base_pay=$2, ot_amount=$3, absent_deduction=$4,
                 late_deduction=$5, total_payable=$6 WHERE id=$7`,
              [r2m(perDay), r2m(salary - absentDed), otAmt, absentDed, lateDed, total, l.id]);
          }
        }
      }
      // Sweep: reverse ANY fins draw whose parsed length was implausible (>20m
      // per piece — mashed multi-value stage-8 entries like "1610-1625" →
      // 16101625mm or "930-897" → 930897mm) and re-post the correct draw from
      // the AVERAGE of the stage-8 numbers. Idempotent: bad rows are deleted and
      // corrected rows say "(corrected):", which this scan's pattern skips.
      {
        const finsBase = { 'FIN-MS-08': 0.011, 'FIN-MS-11': 0.019, 'FIN-SS-08-VE': 0.014, 'FIN-SS-11-VE': 0.020 };
        const txs = await pool.query(
          `SELECT t.*, ii.item_code FROM inventory_transactions t
             JOIN inventory_items ii ON ii.id = t.item_id
            WHERE t.transaction_type='dispatch_to_production'
              AND t.notes LIKE '%Fins by tube length: %mm%'`);
        for (const tx of txs.rows) {
          const m = String(tx.notes).match(/Fins by tube length: ([\d.]+)mm .*× (\d+) pcs .*\(JC ([^)]+)\)/);
          if (!m) continue;
          const badLen = parseFloat(m[1]);
          const pcs = parseInt(m[2], 10);
          if (!(badLen > 20000)) continue; // plausible length — leave it alone
          const qty = Number(tx.quantity);
          const jcRow = await pool.query('SELECT id, order_item_id FROM job_cards WHERE job_card_no=$1 LIMIT 1', [m[3]]);
          const jc = jcRow.rows[0];
          // 1) reverse: stock back, BOM qty_deducted back, drop the bad row
          await pool.query('UPDATE inventory_items SET current_stock = current_stock + $1 WHERE id=$2', [qty, tx.item_id]);
          if (jc?.order_item_id) {
            await pool.query(
              `UPDATE order_item_inventory SET qty_deducted = GREATEST(COALESCE(qty_deducted,0) - $1, 0)
                WHERE order_item_id=$2 AND inventory_item_id=$3`, [qty, jc.order_item_id, tx.item_id]);
          }
          await pool.query('DELETE FROM inventory_transactions WHERE id=$1', [tx.id]);
          // 2) re-deduct from the average of the stage-8 numbers
          const perBase = finsBase[tx.item_code];
          if (!jc || !perBase || !(pcs > 0)) continue;
          const s8 = await pool.query('SELECT value1 FROM production_checklist WHERE job_card_id=$1 AND stage_no=8', [jc.id]);
          const nums = (String(s8.rows[0]?.value1 || '').match(/\d+(?:\.\d+)?/g) || []).map(Number);
          const lengthMm = nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : 0;
          if (!(lengthMm > 0 && lengthMm <= 20000)) continue;
          const kgs = Math.round((lengthMm / 50.8) * perBase * pcs * 1000) / 1000;
          const inv = await pool.query('SELECT current_stock FROM inventory_items WHERE id=$1', [tx.item_id]);
          const newStock = Number(inv.rows[0].current_stock) - kgs;
          await pool.query('UPDATE inventory_items SET current_stock=$1 WHERE id=$2', [newStock, tx.item_id]);
          if (jc.order_item_id) {
            await pool.query(
              `UPDATE order_item_inventory SET qty_deducted = COALESCE(qty_deducted,0) + $1
                WHERE order_item_id=$2 AND inventory_item_id=$3`, [kgs, jc.order_item_id, tx.item_id]);
          }
          const note = String(tx.notes)
            .replace(/Fins by tube length: [\d.]+mm/, `Fins by tube length (corrected): ${Math.round(lengthMm * 100) / 100}mm`)
            .replace(/= [\d.]+kg/, `= ${kgs}kg`);
          await pool.query(
            `INSERT INTO inventory_transactions (item_id, transaction_type, quantity, balance_after, notes, created_by)
             VALUES ($1,'dispatch_to_production',$2,$3,$4,$5)`,
            [tx.item_id, kgs, newStock, note, tx.created_by]);
        }
      }
      // One-off: P PHE 05's single ₹480 freight bill was entered on each of its
      // items. Spread ₹480 across them by material value instead (the =480 guard
      // makes this run once; shares never equal exactly 480 with multiple items).
      await pool.query(`
        UPDATE purchase_order_items poi
           SET receive_transport_cost = ROUND((480.0 * poi.amount / NULLIF(t.total, 0))::numeric, 2)
          FROM purchase_orders po,
               (SELECT SUM(poi2.amount) AS total
                  FROM purchase_order_items poi2 JOIN purchase_orders po2 ON po2.id = poi2.po_id
                 WHERE po2.po_number = 'P PHE 05') t
         WHERE po.id = poi.po_id AND po.po_number = 'P PHE 05'
           AND poi.receive_transport_cost = 480`);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS supplier_items (
          id SERIAL PRIMARY KEY,
          supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
          inventory_item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
          supplier_part_no TEXT,
          supplier_price NUMERIC DEFAULT 0,
          lead_time_days INTEGER,
          min_order_qty NUMERIC DEFAULT 0,
          created_at TIMESTAMPTZ DEFAULT NOW(),
          UNIQUE(supplier_id, inventory_item_id)
        )
      `);

      // ── Customer Queries tables ──────────────────────────────────────────────
      await pool.query(`
        CREATE TABLE IF NOT EXISTS customer_queries (
          id SERIAL PRIMARY KEY,
          query_no TEXT UNIQUE NOT NULL,
          order_id INTEGER NOT NULL REFERENCES orders(id),
          job_card_id INTEGER REFERENCES job_cards(id),
          subject TEXT NOT NULL,
          description TEXT,
          category TEXT DEFAULT 'general',
          priority TEXT DEFAULT 'medium',
          assigned_department TEXT,
          status TEXT DEFAULT 'open',
          return_type TEXT,
          return_status TEXT,
          debit_note_no TEXT,
          return_coupon_no TEXT,
          resolution_summary TEXT,
          resolved_by INTEGER REFERENCES users(id),
          resolved_at TIMESTAMPTZ,
          created_by INTEGER REFERENCES users(id),
          created_at TIMESTAMPTZ DEFAULT NOW(),
          updated_at TIMESTAMPTZ DEFAULT NOW()
        )
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS customer_query_photos (
          id SERIAL PRIMARY KEY,
          query_id INTEGER NOT NULL REFERENCES customer_queries(id) ON DELETE CASCADE,
          file_path TEXT NOT NULL,
          file_name TEXT NOT NULL,
          caption TEXT,
          uploaded_by INTEGER REFERENCES users(id),
          created_at TIMESTAMPTZ DEFAULT NOW()
        )
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS customer_query_messages (
          id SERIAL PRIMARY KEY,
          query_id INTEGER NOT NULL REFERENCES customer_queries(id) ON DELETE CASCADE,
          user_id INTEGER NOT NULL REFERENCES users(id),
          message TEXT NOT NULL,
          created_at TIMESTAMPTZ DEFAULT NOW()
        )
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS customer_query_mentions (
          id SERIAL PRIMARY KEY,
          message_id INTEGER NOT NULL REFERENCES customer_query_messages(id) ON DELETE CASCADE,
          query_id INTEGER NOT NULL REFERENCES customer_queries(id) ON DELETE CASCADE,
          mentioned_user_id INTEGER NOT NULL REFERENCES users(id),
          is_read INTEGER DEFAULT 0,
          created_at TIMESTAMPTZ DEFAULT NOW()
        )
      `);
      // ── Notifications ─────────────────────────────────────────────────────────
      await pool.query(`
        CREATE TABLE IF NOT EXISTS notifications (
          id SERIAL PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          type TEXT NOT NULL,
          title TEXT NOT NULL,
          body TEXT,
          link TEXT,
          source_user_id INTEGER REFERENCES users(id),
          is_read INTEGER DEFAULT 0,
          created_at TIMESTAMPTZ DEFAULT NOW()
        )
      `);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON notifications (user_id, is_read, created_at DESC)`);

      // ── Message attachments ──────────────────────────────────────────────────
      await pool.query(`
        CREATE TABLE IF NOT EXISTS message_attachments (
          id SERIAL PRIMARY KEY,
          message_id INTEGER NOT NULL,
          file_path TEXT NOT NULL,
          file_name TEXT NOT NULL,
          file_size INTEGER DEFAULT 0,
          mime_type TEXT,
          created_at TIMESTAMPTZ DEFAULT NOW()
        )
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS customer_query_message_attachments (
          id SERIAL PRIMARY KEY,
          message_id INTEGER NOT NULL REFERENCES customer_query_messages(id) ON DELETE CASCADE,
          file_path TEXT NOT NULL,
          file_name TEXT NOT NULL,
          file_size INTEGER DEFAULT 0,
          mime_type TEXT,
          created_at TIMESTAMPTZ DEFAULT NOW()
        )
      `);

      // Add customer_query status to orders check constraint (allow new statuses)
      // Also add 'customer_query' and 'product_return' to job_cards status options
      // We'll just add the columns we need, constraints are loose in code
      await pool.query(`ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check`);
      await pool.query(`ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK(status IN (
        'pending_approval','approved','rejected','job_card_created','in_progress',
        'qc_pending','qc_approved','packaging','dispatched','on_hold',
        'customer_query','resolved_dispatched','product_return',
        'fg_qc_pending','fg_qc_approved','in_finished_goods',
        -- Some of the order's job cards have gone out and some have not. An
        -- item over 50 pieces runs as several cards, so this is now the normal
        -- middle of an order's life rather than an exception.
        'partially_dispatched',
        -- Made wrongly in production and replaced by a new order (owner, 9 Oct 2026).
        'replaced'
      ))`);
      // 'inventory_qc' (owner, 6 Oct 2026): Product QC passed, waiting for
      // Inventory QC. 'rejected' (owner, 7 Oct 2026): every piece rejected in
      // production, closed after Inventory QC. 'scrapped' (7 Oct 2026): a
      // debit-note return that failed QC and was scrapped, its reusable parts
      // into the rework bin. They must be in THIS list too —
      // this runs on every boot, and re-adding the constraint without them
      // would fail once any card is there, silently skipping every migration
      // after it. Dropped and re-added in one transaction, so the table is
      // never left without the check.
      {
        const c = await pool.connect();
        try {
          await c.query(`BEGIN`);
          await c.query(`ALTER TABLE job_cards DROP CONSTRAINT IF EXISTS job_cards_status_check`);
          await c.query(`ALTER TABLE job_cards ADD CONSTRAINT job_cards_status_check CHECK(status IN (
            'pending','in_progress','on_hold','qc_pending','inventory_qc','qc_approved','completed','dispatched',
            'customer_query','product_return','repair_in_progress','repaired_dispatched','resolved_dispatched','rejected','scrapped',
            'replaced'
          ))`);
          await c.query(`COMMIT`);
        } catch (e) { await c.query(`ROLLBACK`).catch(() => {}); throw e; }
        finally { c.release(); }
      }

      // ── Kotak reconciliation, 13 – 24 Aug 2026 ───────────────────────────────
      // Tallied line by line against the Kotak statement (a/c XX5595, 13–24 Aug:
      // opens 1,70,253.68, closes 10,126.87, 39 transactions). The app read
      // 40,464.77 — 30,337.90 high. Every fix is guarded on the wrong state still
      // being present, so the block applies once and never re-runs.
      {
        const { rows: accts } = await pool.query(`SELECT id, name FROM bank_accounts`);
        const idOf = (n) => (accts.find(a => a.name.toLowerCase() === n) || {}).id || null;
        const kotak = idOf('kotak'), kalupur = idOf('kalupur');
        if (kotak && kalupur) {
          // 1. Eight entries carry the date they were recorded, not the date the
          //    bank moved the money. Ashapura matters most: sitting a week early
          //    made the 12-Aug balance look 24,426 short AND the 19-Aug UPI look
          //    missing — one mistake surfacing as two. The rest are day-accuracy
          //    only. Each guard names the wrong date, so each runs exactly once.
          const redate = [
            ['2026-08-12', '2026-08-19', 24426,     `TRIM(COALESCE(paid_to,'')) ILIKE 'ASHAPURA AIR SOLUTION'`],
            ['2026-08-18', '2026-08-17', 32630,     `COALESCE(description,'') ILIKE '%therolab%'`],
            ['2026-08-17', '2026-08-18', 2650,      `TRIM(COALESCE(paid_to,'')) ILIKE 'ARUN & SONS'`],
            ['2026-08-17', '2026-08-14', 450,       `COALESCE(paid_to,'') ILIKE 'nayan bhai%'`],
            ['2026-08-17', '2026-08-16', 102897,    `TRIM(COALESCE(paid_to,'')) ILIKE 'Khimishia Associates'`],
            ['2026-08-18', '2026-08-19', 4042,      `COALESCE(paid_to,'') ILIKE '%OMEGA DIA WORK%'`],
            ['2026-08-14', '2026-08-13', 4500,      `COALESCE(paid_to,'') ILIKE 'hamal'`],
            ['2026-08-14', '2026-08-13', 1080,      `COALESCE(description,'') ILIKE '%dhaval industries%'`],
          ];
          for (const [from, to, amt, match] of redate) {
            await pool.query(
              `UPDATE petty_cash_entries SET entry_date=$1
                WHERE entry_date=$2 AND amount=$3 AND payment_method='paid_bank'
                  AND bank_account_id=$4 AND ${match}`, [to, from, amt, kotak]);
          }

          // 2. ₹300 of the 14-Aug Lalji Mulji transport was booked into the 17-Aug
          //    "MIscellenious" lump instead. The bank shows 4,050 and 1,04,190;
          //    the app had 3,750 and 1,04,490. Offsetting, so the closing balance
          //    was never wrong — but both days were.
          await pool.query(
            `UPDATE petty_cash_entries SET amount=4050
              WHERE entry_date='2026-08-14' AND amount=3750 AND payment_method='paid_bank'
                AND COALESCE(paid_to,'') ILIKE '%lalji mulji%'`);
          await pool.query(
            `UPDATE petty_cash_entries SET amount=104190
              WHERE entry_date='2026-08-17' AND amount=104490 AND payment_method='paid_bank'`);
          // 3. Sabarmati Gas: bank took 17,070.01, entered as 17,064.11.
          await pool.query(
            `UPDATE petty_cash_entries SET amount=17070.01
              WHERE amount=17064.11 AND payment_method='paid_bank'
                AND COALESCE(paid_to,'') ILIKE '%sabarmati gas%'`);

          // 4. Eleven statement lines had never been entered. Categories are the
          //    owner's own (Aug 2026); Lalji Mulji's 21-Aug ₹4,720 is deliberately
          //    left uncategorised pending confirmation from their accountant.
          //    The guard matches only what a later correction can't change: date,
          //    type, amount, bank. It used to match payee + description too, so
          //    correcting a row made the next boot add the original back as a
          //    duplicate (30 Sep 2026: the 19-Aug ₹6,050 re-filed from RAMESHKUMAR
          //    RAT to A S Plating came back as #1438), and the 19-Aug rent row was
          //    re-added and deleted again on every boot. All ten exist, so this only
          //    adds a line on a database restored from before 23 Aug 2026.
          const add = [
            ['2026-08-18', 'expense', 46020,    'MIscellenious',  'AUSTENITE TUBE INDUSTRIES PRIVATE LIMITED', 'NEFT — tube purchase (P PHE 24)'],
            ['2026-08-19', 'expense', 6050,     'MIscellenious',  'RAMESHKUMAR RAT',        'UPI — payment details to be updated'],
            ['2026-08-19', 'expense', 50557.50, 'Office Expense', 'bhikhabhai Patel',       'Rent'],
            ['2026-08-19', 'expense', 32602.50, 'Office Expense', 'SANJAYKUMAR HEMA',       'Rent'],
            ['2026-08-20', 'expense', 108,      'Office Expense', 'GOODS AND SERVICES TAX', 'GST payment'],
            ['2026-08-20', 'expense', 4000,     'Office Expense', 'TIN 2 O',                'TDS payment'],
            ['2026-08-21', 'expense', 4720,     null,             'LALJI MULJI TRANSPORT',  'UPI — category to be confirmed with accounts'],
            ['2026-08-19', 'top_up',  100000,   null,             null,                     'Peena Mitesh Shah'],
            ['2026-08-20', 'top_up',  3000,     null,             null,                     'Vama Mitesh Shah'],
            ['2026-08-21', 'top_up',  14768,    null,             null,                     'Steel Med Pharma — INV NO 86 cleared'],
          ];
          for (const [date, type, amt, cat, payee, desc] of add) {
            await pool.query(
              `INSERT INTO petty_cash_entries (entry_date, entry_type, category, description, paid_to,
                 amount, payment_method, affects_cash, bank_account_id, created_by)
               SELECT $1,$2,$3,$4,$5,$6,'paid_bank',TRUE,$7,3
                WHERE NOT EXISTS (
                  SELECT 1 FROM petty_cash_entries
                   WHERE entry_date=$1 AND entry_type=$2 AND amount=$6
                     AND payment_method='paid_bank' AND bank_account_id=$7)`,
              [date, type, cat, desc, payee, amt, kotak]);
          }

          // 5. The 19-Aug ₹4,042 NEFT to "M/S PEENA HEAT E / THE KAL" is a move
          //    between their own accounts, so it posts as a linked pair exactly
          //    like the Bank Transfer endpoint builds it: Kotak down, Kalupur up,
          //    joined by transfer_entry_id so deleting one removes both.
          const { rows: xfer } = await pool.query(
            `INSERT INTO petty_cash_entries (entry_date, entry_type, category, description, paid_to,
               amount, payment_method, affects_cash, bank_account_id, created_by)
             SELECT '2026-08-19','expense','Bank Transfer','Transferred to Kalupur','Kalupur',
               4042,'paid_bank',TRUE,$1,3
              WHERE NOT EXISTS (
                SELECT 1 FROM petty_cash_entries
                 WHERE entry_date='2026-08-19' AND amount=4042 AND category='Bank Transfer')
             RETURNING id`, [kotak]);
          if (xfer.length) {
            await pool.query(
              `INSERT INTO petty_cash_entries (entry_date, entry_type, category, description, paid_to,
                 amount, payment_method, affects_cash, transfer_entry_id, bank_account_id, created_by)
               VALUES ('2026-08-19','top_up',NULL,'Transferred from Kotak',NULL,
                 4042,'paid_bank',TRUE,$1,$2,3)`, [xfer[0].id, kalupur]);
          }
        }
      }

      // Owner-confirmed: the 20-Aug ₹3,540 "Repeat payment — SS Plate" to Shivaksh
      // Laser (Unpaid Bank) duplicates the 13-Aug payment that already sits in the
      // ledger as paid. Shivaksh was paid 05-Aug, refunded 07-Aug, then paid again
      // 13-Aug — and the 13–24 Aug statement carries exactly one ₹3,540 debit, on
      // 13-Aug, which that entry already claims. Nothing matches it in cash or
      // Kalupur either, so the repeat is a second recording, not a second payment.
      // Narrow guard → runs once, and cannot touch the real 13-Aug entry.
      await pool.query(`
        DELETE FROM petty_cash_entries
         WHERE entry_date='2026-08-20' AND amount=3540 AND payment_method='unpaid_bank'
           AND COALESCE(paid_to,'') ILIKE '%shivaksh%'
           AND COALESCE(description,'') ILIKE '%repeat payment%'`);

      // A partial-dispatch split of a Finished Goods inventory card used to lose
      // is_fg / fg_source_id, because the child INSERT never carried them. The
      // child then rendered the full 29-stage production checklist for material
      // it never produced — it came out of FG stock — so the shopfloor saw
      // "Coil + Tube Cutting" on a card whose real next step was Megger. The
      // split endpoint now inherits both; this repairs cards already split.
      // Matches on the parent's flag, so it fixes only genuine mismatches and
      // is a no-op once clean.
      await pool.query(`
        UPDATE job_cards c
           SET is_fg = TRUE, fg_source_id = COALESCE(c.fg_source_id, pa.fg_source_id)
          FROM job_cards pa
         WHERE pa.id = c.parent_job_card_id
           AND pa.is_fg = TRUE
           AND COALESCE(c.is_fg, FALSE) = FALSE`);

      // Owner correction: the 19-Aug ₹32,602.50 rent NEFT was reconciled under
      // the bank's beneficiary-account name "SANJAYKUMAR HEMA"; the landlord's
      // actual name is Rajesh Jayantilal Patel. Guarded on the old name.
      await pool.query(`
        UPDATE petty_cash_entries SET paid_to='Rajesh Jayantilal Patel'
         WHERE entry_date='2026-08-19' AND amount=32602.50
           AND payment_method='paid_bank' AND paid_to='SANJAYKUMAR HEMA'`);

      // ── Kotak/Kalupur corrections, 24–26 Aug 2026 (owner-verified live) ─────
      // Real Kotak balance 69,534.99 on 26 Aug. Three things were off:
      // the 19-Aug rent NEFT bounced back on 24 Aug and was re-sent the same
      // day (the owner re-entered the re-send but dated it 19 Aug, and the
      // return credit was never recorded); the two ICICI Lombard debits were
      // entered ₹9.44 short of what the bank took and a day late; and the
      // three 25-Aug receipts were dated 26 Aug. All guarded → run once.
      {
        const { rows: accts } = await pool.query(`SELECT id, name FROM bank_accounts`);
        const idOf = (n) => (accts.find(a => a.name.toLowerCase() === n) || {}).id || null;
        const kotak = idOf('kotak'), kalupur = idOf('kalupur');
        if (kotak && kalupur) {
          // 1. Two identical rent debits sit on 19 Aug; the bank shows one on
          //    19 Aug and one (the re-send) on 24 Aug. The owner was entering
          //    the 24-Aug re-send live while this first ran, so handle both
          //    states: if a 24-Aug debit already exists, the newer 19-Aug row
          //    is redundant — delete it; otherwise move it to 24 Aug. Either
          //    way one row remains on each date and neither branch re-runs.
          const rentDup = `
            SELECT MAX(id) FROM petty_cash_entries
             WHERE entry_date='2026-08-19' AND amount=32602.50
               AND entry_type='expense' AND payment_method='paid_bank'
               AND COALESCE(paid_to,'')='Rajesh Jayantilal Patel'
             GROUP BY entry_date HAVING COUNT(*) > 1`;
          const resent = `
            SELECT 1 FROM petty_cash_entries
             WHERE entry_date='2026-08-24' AND amount=32602.50
               AND entry_type='expense' AND payment_method='paid_bank'`;
          await pool.query(
            `DELETE FROM petty_cash_entries WHERE id = (${rentDup}) AND EXISTS (${resent})`);
          await pool.query(`
            UPDATE petty_cash_entries
               SET entry_date='2026-08-24',
                   description='Rent — re-sent after the 19 Aug NEFT bounced'
             WHERE id = (${rentDup})`);
          // If the owner entered the re-send while an earlier pass had already
          // moved the duplicate here (both raced on 26 Aug), 24 Aug ends up
          // with two identical debits — drop the auto-described one, keeping
          // the owner's own entry. Guarded on both still being present.
          await pool.query(`
            DELETE FROM petty_cash_entries
             WHERE entry_date='2026-08-24' AND amount=32602.50
               AND entry_type='expense' AND payment_method='paid_bank'
               AND description='Rent — re-sent after the 19 Aug NEFT bounced'
               AND (SELECT COUNT(*) FROM petty_cash_entries
                     WHERE entry_date='2026-08-24' AND amount=32602.50
                       AND entry_type='expense' AND payment_method='paid_bank') > 1`);
          // And if the racing deletes left NO 24-Aug re-send at all, restore
          // it. With the dedup above running first, every possible interleaving
          // converges on exactly one 24-Aug debit.
          await pool.query(`
            INSERT INTO petty_cash_entries (entry_date, entry_type, category, description, paid_to,
              amount, payment_method, affects_cash, bank_account_id, created_by)
            SELECT '2026-08-24','expense','Office Expense','Rent — re-sent after the 19 Aug NEFT bounced','Rajesh Jayantilal Patel',
              32602.50,'paid_bank',TRUE,$1,3
             WHERE NOT EXISTS (${resent})`, [kotak]);
          // 2. The bounce itself: 24-Aug return credit of the 19-Aug payment.
          await pool.query(`
            INSERT INTO petty_cash_entries (entry_date, entry_type, category, description, paid_to,
              amount, payment_method, affects_cash, bank_account_id, created_by)
            SELECT '2026-08-24','top_up',NULL,'Returned — 19 Aug rent NEFT to Sanjaykumar Hema bounced',NULL,
              32602.50,'paid_bank',TRUE,$1,3
             WHERE NOT EXISTS (
               SELECT 1 FROM petty_cash_entries
                WHERE entry_date='2026-08-24' AND entry_type='top_up' AND amount=32602.50
                  AND payment_method='paid_bank' AND bank_account_id=$1)`, [kotak]);
          // 3. ICICI Lombard: bank took 57,336.44 and 20,026.44 on 25 Aug;
          //    entered as 57,327 / 20,017 dated 26 Aug. Amount guards.
          await pool.query(`
            UPDATE petty_cash_entries SET amount=57336.44, entry_date='2026-08-25'
             WHERE amount=57327 AND entry_type='expense' AND payment_method='paid_bank'
               AND bank_account_id=$1`, [kotak]);
          await pool.query(`
            UPDATE petty_cash_entries SET amount=20026.44, entry_date='2026-08-25'
             WHERE amount=20017 AND entry_type='expense' AND payment_method='paid_bank'
               AND bank_account_id=$1`, [kotak]);
          // 4. The three receipts the bank credited on 25 Aug, entered as 26 Aug.
          const redate25 = [[32936, '%thermolab%'], [23835, '%s v enterprises%'], [80000, '%peena mitesh shah%']];
          for (const [amt, match] of redate25) {
            await pool.query(`
              UPDATE petty_cash_entries SET entry_date='2026-08-25'
               WHERE entry_date='2026-08-26' AND entry_type='top_up' AND amount=$1
                 AND payment_method='paid_bank' AND bank_account_id=$2
                 AND COALESCE(description,'') ILIKE $3`, [amt, kotak, match]);
          }
          // 5. Kalupur: ₹295 NESL (information-utility) charge on 21 Aug —
          //    owner chose a new "Bank Charges" category for it.
          await pool.query(`
            INSERT INTO petty_cash_entries (entry_date, entry_type, category, description, paid_to,
              amount, payment_method, affects_cash, bank_account_id, created_by)
            SELECT '2026-08-21','expense','Bank Charges','NESL charge','NESL',
              295,'paid_bank',TRUE,$1,3
             WHERE NOT EXISTS (
               SELECT 1 FROM petty_cash_entries
                WHERE entry_date='2026-08-21' AND amount=295 AND payment_method='paid_bank'
                  AND bank_account_id=$1 AND COALESCE(paid_to,'')='NESL')`, [kalupur]);
        }
      }

      // One-off: the Zoho invoice attachment on entry 83 was uploaded with a
      // ~270-char filename, longer than macOS's 255-byte cap — it broke the
      // daily local backup mirror on every run from 18 Aug (uploads now cap
      // filenames; see middleware/upload.js). The object has been copied in
      // the bucket to a short key; point the attachment at it. Guarded on the
      // old path still being stored.
      await pool.query(`
        UPDATE petty_cash_attachments
           SET file_path='petty-cash/1787204027351_zoho_invoice.pdf'
         WHERE file_path LIKE 'petty-cash/1787204027351\_D5IkRS2q%'`);

      // ── CAPA (Corrective and Preventive Action) reports ─────────────────────
      // Created when a job card's cumulative rejections cross 3 pieces, or when
      // a customer query is raised. The production user completes the report in
      // an AI-facilitated conversation (Claude interrogates for root cause and
      // reviews photos); the owner's approval unlocks the card. Conversation is
      // stored as JSONB [{role,text,photos:[{path,name}],by,at}].
      await pool.query(`
        CREATE TABLE IF NOT EXISTS capa_reports (
          id SERIAL PRIMARY KEY,
          job_card_id INTEGER NOT NULL REFERENCES job_cards(id) ON DELETE CASCADE,
          order_id INTEGER REFERENCES orders(id),
          customer_query_id INTEGER REFERENCES customer_queries(id),
          trigger_type TEXT NOT NULL CHECK (trigger_type IN ('rejections','customer_query')),
          trigger_total INTEGER,
          status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','awaiting_approval','approved')),
          problem_statement TEXT,
          root_cause TEXT,
          corrective_action TEXT,
          preventive_action TEXT,
          conversation JSONB NOT NULL DEFAULT '[]',
          reopen_note TEXT,
          created_by INTEGER REFERENCES users(id),
          approved_by INTEGER REFERENCES users(id),
          approved_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ DEFAULT NOW(),
          updated_at TIMESTAMPTZ DEFAULT NOW()
        )
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS capa_photos (
          id SERIAL PRIMARY KEY,
          capa_id INTEGER NOT NULL REFERENCES capa_reports(id) ON DELETE CASCADE,
          file_path TEXT NOT NULL,
          original_name TEXT,
          created_by INTEGER REFERENCES users(id),
          created_at TIMESTAMPTZ DEFAULT NOW()
        )
      `);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_capa_job_card ON capa_reports(job_card_id, status)`);

      // The per-stage quick-approve rejection hold (3+ at one stage) is retired —
      // owner's decision: every serious rejection now gates through the CAPA
      // (3 or more pieces total). Convert cards caught mid-transition: on hold
      // with a pending stage hold and 3+ rejections but no CAPA yet → open a
      // CAPA and retire the pending hold. Guarded: once a CAPA is active the
      // insert skips, and no new pending holds can be created.
      await pool.query(`
        INSERT INTO capa_reports (job_card_id, order_id, trigger_type, trigger_total, created_by)
        SELECT jc.id, jc.order_id, 'rejections', t.total, jc.uploaded_by
          FROM job_cards jc
          JOIN LATERAL (SELECT COALESCE(SUM(rejection_qty),0)::int AS total
                          FROM production_checklist WHERE job_card_id=jc.id) t ON TRUE
         WHERE jc.status IN ('on_hold','pending','in_progress','repair_in_progress')
           AND t.total >= 3
           AND NOT EXISTS (SELECT 1 FROM capa_reports c
                            WHERE c.job_card_id=jc.id AND c.status IN ('open','awaiting_approval'))
           AND t.total > COALESCE((SELECT MAX(trigger_total) FROM capa_reports c2
                                    WHERE c2.job_card_id=jc.id AND c2.trigger_type='rejections'
                                      AND c2.status IN ('approved','waived')), 0)`);
      await pool.query(`
        UPDATE job_cards SET status='on_hold'
         WHERE status IN ('pending','in_progress','repair_in_progress')
           AND id IN (SELECT job_card_id FROM capa_reports
                       WHERE status IN ('open','awaiting_approval'))`);
      await pool.query(`
        UPDATE job_card_holds SET status='approved', approved_at=NOW()
         WHERE status='pending'
           AND job_card_id IN (SELECT job_card_id FROM capa_reports
                                WHERE status IN ('open','awaiting_approval'))`);

      // ── P PHE 14 brazing-ring QC repairs (owner-requested, 31 Aug 2026) ─────
      // A stale-row bug (fixed in routes/purchaseOrders.js) meant both brazing
      // QC approvals recorded on 31 Aug added NO stock: receiveItemStock saw a
      // blank qc_weight_10 and refused the kg→pcs conversion.
      // 1. Item 27 (Brazing Ring 11mm): owner says the QC itself was done
      //    wrongly (its note describes a part-quantity/PT split but it was
      //    approved in full) — reset it to pending so QC can be redone. Nothing
      //    to reverse: no stock, lot, or debit note was created. Guarded on the
      //    bad 31-Aug approval with no stock transaction behind it.
      await pool.query(`
        UPDATE purchase_order_items
           SET qc_status=NULL, qc_weight_10=NULL, qc_received_qty=NULL, qc_rejected_qty=NULL,
               qc_image_file=NULL, qc_image_name=NULL, qc_observations=NULL,
               qc_rejection_reason=NULL, qc_by=NULL, qc_at=NULL
         WHERE id=27 AND qc_status='approved' AND qc_at::date='2026-08-31'
           AND NOT EXISTS (SELECT 1 FROM inventory_transactions t
                            WHERE t.item_id=purchase_order_items.inventory_item_id
                              AND t.transaction_type='purchase_in' AND t.po_number='P PHE 14')`);
      // 2. Item 26 (Brazing Ring 8mm): its approval stands ("OK", 0.25 kg at
      //    0.006 kg/10pcs) — backfill the stock the bug swallowed, exactly as
      //    receiveItemStock would have: 0.25/0.006×10 = 416.67 pcs, landed
      //    (20151.75 material + 110.53 freight)/416.67 = ₹48.63/pc. Guarded on
      //    no purchase_in existing for BRZ-08 against this PO.
      {
        const { rows: done } = await pool.query(`
          SELECT 1 FROM inventory_transactions
           WHERE item_id=162 AND transaction_type='purchase_in' AND po_number='P PHE 14'`);
        const { rows: ok } = await pool.query(`
          SELECT 1 FROM purchase_order_items WHERE id=26 AND qc_status='approved'`);
        if (!done.length && ok.length) {
          await pool.query(`
            INSERT INTO inventory_fifo_lots (item_id, po_id, qty_original, qty_remaining, unit_cost, received_at)
            VALUES (162, 15, 416.67, 416.67, 48.63, NOW())`);
          await pool.query(`
            UPDATE inventory_items SET current_stock = current_stock + 416.67, unit_cost = 48.63
             WHERE id = 162`);
          await pool.query(`
            INSERT INTO inventory_transactions (item_id, transaction_type, quantity, balance_after, po_number, supplier_name, notes, created_by)
            SELECT 162, 'purchase_in', 416.67, current_stock, 'P PHE 14',
                   COALESCE((SELECT s.name FROM suppliers s JOIN purchase_orders po ON po.supplier_id=s.id WHERE po.id=15), ''),
                   'PO received (QC approved): P PHE 14 — 0.25 kgs @ 0.006kg/10pcs = 416.67 pcs @ landed ₹48.63/pc (backfilled: stock add was skipped by a bug at QC time)',
                   (SELECT qc_by FROM purchase_order_items WHERE id=26)
              FROM inventory_items WHERE id=162`);
        }
      }

      // ── ORD-091-26 BOM backfill (owner-requested, 31 Aug 2026) ──────────────
      // The 99-pc FG order dispatched with NO BOM lines, so its prep parts never
      // deducted. Copy the BOM from the same drawing's ORD-093-26 item (20 pcs:
      // pins 50/50, nuts 100, bushes 100 → scaled ×99/20 and rounded to whole
      // pieces: 248/248/495/495), and — because the card is already dispatched —
      // deduct in the same stroke: lines land fully consumed, stock drops, one
      // transaction each, item marked settled. Guarded on the item having no
      // lines, so it runs exactly once.
      {
        const { rows: has } = await pool.query(
          'SELECT 1 FROM order_item_inventory WHERE order_item_id=176 LIMIT 1');
        if (!has.length) {
          const lines = [[59, 248], [60, 248], [170, 495], [178, 495]];
          for (const [invId, qty] of lines) {
            await pool.query(
              `INSERT INTO order_item_inventory (order_item_id, inventory_item_id, qty, qty_deducted)
               VALUES (176, $1, $2::numeric, $2::numeric)`, [invId, qty]);
            await pool.query(
              'UPDATE inventory_items SET current_stock = current_stock - $1 WHERE id=$2',
              [qty, invId]);
            await pool.query(`
              INSERT INTO inventory_transactions (item_id, transaction_type, quantity, balance_after, notes, created_by)
              SELECT $1, 'dispatch_to_production', $2, current_stock,
                     'Order: ORD-091-26 | Dwg: PT-Utype-24U-1kw | Consumed (BOM backfilled after dispatch — copied from ORD-093-26, scaled 20→99 pcs)',
                     (SELECT id FROM users WHERE role='owner' LIMIT 1)
                FROM inventory_items WHERE id=$1`, [invId, qty]);
          }
          await pool.query('UPDATE order_items SET inventory_deducted=true WHERE id=176');
        }
      }

      // One-off (owner, 1 Sep 2026): the 01-Sep ₹260 porter plating-transport
      // entry (A S Plating return) was recorded as Cash but was actually paid
      // from the Kotak bank account — a one-time thing; the ₹230 one really
      // was cash and stays. Guarded on it still being cash.
      await pool.query(`
        UPDATE petty_cash_entries
           SET payment_method='paid_bank',
               bank_account_id=(SELECT id FROM bank_accounts WHERE lower(name)='kotak')
         WHERE entry_date='2026-09-01' AND category='Plating Transportation'
           AND payment_method='cash' AND amount=260
           AND COALESCE(paid_to,'') ILIKE 'porter'`);
      // …and revert its ₹230 sibling: a superseded migration variant briefly
      // shipped locally and flipped it to bank on one boot — the owner confirms
      // that one really was paid in cash. Guarded on the wrong state.
      await pool.query(`
        UPDATE petty_cash_entries
           SET payment_method='cash', bank_account_id=NULL
         WHERE entry_date='2026-09-01' AND category='Plating Transportation'
           AND payment_method='paid_bank' AND amount=230
           AND COALESCE(paid_to,'') ILIKE 'porter'`);

      // One-off (owner, 2 Sep 2026): the 18-Aug UGVCL electricity bill
      // (₹6,886.70, consumer 23002011134) was marked paid against Kalupur by
      // mistake — it went out of Kotak. Guarded on the wrong tag.
      await pool.query(`
        UPDATE petty_cash_entries
           SET bank_account_id=(SELECT id FROM bank_accounts WHERE lower(name)='kotak')
         WHERE amount=6886.70 AND payment_method='paid_bank'
           AND COALESCE(paid_to,'') ILIKE 'ugvcl - 23002011134'
           AND bank_account_id=(SELECT id FROM bank_accounts WHERE lower(name)='kalupur')`);

      // Payroll: accounts now works the run fully; the owner reviews changes.
      // original_snapshot freezes the lines as parsed (for "Print Original");
      // payroll_change_log records every tracked edit with old/new + remark.
      await pool.query(`ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS original_snapshot JSONB`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS payroll_change_log (
          id SERIAL PRIMARY KEY,
          run_id INTEGER NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
          line_id INTEGER,
          employee_name TEXT,
          changes JSONB NOT NULL DEFAULT '[]',
          remark TEXT,
          changed_by INTEGER REFERENCES users(id),
          created_at TIMESTAMPTZ DEFAULT NOW()
        )
      `);

      // One-off (owner, 2 Sep 2026): the 02-Sep ₹210 porter plating-transport
      // (to vendor, A S Plating) was recorded as Cash but went out of Kotak.
      // Guarded on it still being cash, so it applies once.
      await pool.query(`
        UPDATE petty_cash_entries
           SET payment_method='paid_bank',
               bank_account_id=(SELECT id FROM bank_accounts WHERE lower(name)='kotak')
         WHERE id=506 AND entry_date='2026-09-02' AND amount=210
           AND category='Plating Transportation' AND payment_method='cash'`);

      // Orders whose every job card is finished — dispatched, or QC-routed
      // entirely into Finished Goods stock — were stuck at 'qc_approved'
      // forever, since nothing ever "dispatches" a card that went to stock.
      // Owner's decision (Sep 2026): they get their own terminal status,
      // 'in_finished_goods', kept distinct from real customer dispatches so
      // reports don't conflate the two. Guarded, so it settles any such order
      // once and stays a no-op afterwards.
      await pool.query(`
        UPDATE orders o SET status='in_finished_goods'
         WHERE o.status='qc_approved'
           AND EXISTS (SELECT 1 FROM job_cards jc WHERE jc.order_id=o.id)
           AND NOT EXISTS (
             SELECT 1 FROM job_cards jc
              WHERE jc.order_id=o.id
                AND jc.status NOT IN ('dispatched','resolved_dispatched','repaired_dispatched')
                AND NOT (jc.status='qc_approved' AND jc.qc_route='finished_goods'
                         AND COALESCE(jc.qc_dispatch_qty,0)=0))
           AND EXISTS (
             SELECT 1 FROM job_cards jc
              WHERE jc.order_id=o.id AND jc.status='qc_approved'
                AND jc.qc_route='finished_goods' AND COALESCE(jc.qc_dispatch_qty,0)=0)`);

      // Owner correction (3 Sep 2026): ORD-119-26 was built with MS brackets,
      // not the SS ones design had selected. The owner repointed the BOM to
      // BKT-FMH-H788 (MS) in the app and the 200 SS pieces came back, but the
      // MS item was never charged — its BOM lines read qty_deducted 200 while
      // its stock still showed the full 752. Charge the 200 so stock matches
      // what the BOM says was consumed. SS stays at 0 (owner-confirmed).
      // Guarded on the MS lines being marked deducted with no ORD-119-26
      // transaction behind them, so it applies exactly once.
      {
        const { rows: owed } = await pool.query(`
          SELECT COALESCE(SUM(oii.qty_deducted),0)::float AS qty
            FROM order_item_inventory oii
            JOIN order_items oi ON oi.id = oii.order_item_id
            JOIN orders o ON o.id = oi.order_id
           WHERE o.order_code='ORD-119-26' AND oii.inventory_item_id=180
             AND COALESCE(oii.qty_deducted,0) > 0`);
        const { rows: already } = await pool.query(`
          SELECT 1 FROM inventory_transactions
           WHERE item_id=180 AND notes ILIKE '%ORD-119-26%' LIMIT 1`);
        const qty = Number(owed[0]?.qty || 0);
        if (qty > 0 && !already.length) {
          await pool.query('UPDATE inventory_items SET current_stock = current_stock - $1 WHERE id=180', [qty]);
          await pool.query(`
            INSERT INTO inventory_transactions (item_id, transaction_type, quantity, balance_after, notes, created_by)
            SELECT 180, 'dispatch_to_production', $1, current_stock,
                   'Order: ORD-119-26 | Consumed — MS brackets were used, not the SS ones originally selected (stock had not been charged when the BOM was corrected)',
                   (SELECT id FROM users WHERE role='owner' LIMIT 1)
              FROM inventory_items WHERE id=180`, [qty]);
        }
      }

      // ── Inventory drawing versions ─────────────────────────────────────────
      // Design can now attach a newly approved drawing to an inventory item.
      // Each upload is a new version; the item's drawing_file keeps pointing at
      // the current one (so every existing consumer keeps working), older
      // versions are hidden from use but never deleted — the owner and design
      // see the full timeline. Backfill: every item that already has a drawing
      // gets it recorded as version 1 (dated to the item's creation).
      await pool.query(`
        CREATE TABLE IF NOT EXISTS inventory_item_drawings (
          id SERIAL PRIMARY KEY,
          item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
          version INTEGER NOT NULL,
          file_path TEXT NOT NULL,
          original_name TEXT,
          notes TEXT,
          uploaded_by INTEGER REFERENCES users(id),
          uploaded_at TIMESTAMPTZ DEFAULT NOW(),
          superseded_at TIMESTAMPTZ,
          UNIQUE(item_id, version)
        )
      `);
      await pool.query(`
        INSERT INTO inventory_item_drawings (item_id, version, file_path, original_name, notes, uploaded_by, uploaded_at)
        SELECT ii.id, 1, ii.drawing_file, ii.drawing_original_name, 'Existing drawing (recorded when versioning was introduced)',
               ii.created_by, COALESCE(ii.created_at, NOW())
          FROM inventory_items ii
         WHERE ii.drawing_file IS NOT NULL AND ii.drawing_file <> ''
           AND NOT EXISTS (SELECT 1 FROM inventory_item_drawings d WHERE d.item_id = ii.id)`);

      // Owner override (17 Sep 2026): PT_RPH-7.5KW-3IN1-2 was locked by CAPA #3
      // (3 pcs rejected at stage 8 Draw). The owner chose to resume work without
      // completing the report, so the CAPA is closed as waived — recorded rather
      // than deleted, so the history shows a CAPA was raised and consciously
      // set aside — and the card returns to in_progress. Guarded on the CAPA
      // still being open with no root cause, so it applies once.
      await pool.query(`
        UPDATE capa_reports
           SET status='approved', approved_by=(SELECT id FROM users WHERE role='owner' LIMIT 1),
               approved_at=NOW(), updated_at=NOW(),
               problem_statement=COALESCE(problem_statement,
                 '3 pieces rejected at stage 8 (Draw) — after draw the light test passed but a creak showed on the bend.'),
               root_cause=COALESCE(root_cause,
                 'Not investigated — the owner waived the CAPA and released the job card to resume production.'),
               corrective_action=COALESCE(corrective_action, 'None recorded (CAPA waived by owner).'),
               preventive_action=COALESCE(preventive_action, 'None recorded (CAPA waived by owner).')
         WHERE id=3 AND status='open' AND root_cause IS NULL`);
      await pool.query(`
        UPDATE job_cards SET status='in_progress'
         WHERE job_card_no='PT_RPH-7.5KW-3IN1-2' AND status='on_hold'
           AND EXISTS (SELECT 1 FROM capa_reports c
                        WHERE c.job_card_id=job_cards.id AND c.id=3 AND c.status='approved')`);

      // Plating instructions must come from the dropdown (owner, Sep 2026), but
      // years of free text left 152 of 237 items on spellings like "NICKLE
      // PLATING", "NONE", "ELECTRPOLISH" — the same five instructions written
      // 19 different ways, which no filter or report could group. Normalise them
      // onto the canonical five so existing orders stay editable and the new
      // rule can be enforced. Case/spelling variants only; nothing ambiguous is
      // touched, and rows already canonical are left alone.
      await pool.query(`
        UPDATE order_items SET plating_instructions =
          CASE
            WHEN TRIM(plating_instructions) ~* '^(none|no[[:space:]]*plating)$'   THEN 'No Plating'
            WHEN TRIM(plating_instructions) ~* '(nickel|nickle)'                  THEN 'Nickel Plating'
            WHEN TRIM(plating_instructions) ~* '(electro|electr)[[:space:]]*polish' THEN 'Electropolish'
            WHEN TRIM(plating_instructions) ~* '(teflon|ptfe)'                    THEN 'Teflon Coating'
            WHEN TRIM(plating_instructions) ~* 'buffing'                          THEN 'Buffing'
            ELSE plating_instructions
          END
         WHERE plating_instructions IS NOT NULL
           AND TRIM(plating_instructions) NOT IN
               ('Nickel Plating','Electropolish','Teflon Coating','Buffing','No Plating')`);
      // …and trim the stray whitespace ("No Plating " etc.) so the stored value
      // matches the dropdown option exactly, not just after trimming.
      await pool.query(`
        UPDATE order_items SET plating_instructions = TRIM(plating_instructions)
         WHERE plating_instructions IS NOT NULL AND plating_instructions <> TRIM(plating_instructions)`);

      // Fins deducted on every QC settle with nothing to stop them doing it
      // twice — and a QC rejection that returns work to stage 29 settles too,
      // so a rejected card drew fin strip for goods back on the floor. These
      // give fins the same per-card guard tube, coil and filling already have.
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS fins_deducted BOOLEAN DEFAULT FALSE`);
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS fins_kg NUMERIC`);

      // What a generated job card was made from, so it can be re-rendered at
      // print time rather than only existing as the file saved at creation.
      // That is what lets the card and its material slip come out of one print
      // job, and lets a reprint carry its stamp — the stored file cannot, since
      // it is written once.
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS generated_spec JSONB`);

      // Every material slip that gets printed, so the store can tell an original
      // from a copy. A browser cannot be stopped from printing a page twice, so
      // the first print comes out clean and every one after it is stamped
      // REPRINT with the date and who printed it.
      await pool.query(`
        CREATE TABLE IF NOT EXISTS material_slip_prints (
          id SERIAL PRIMARY KEY,
          job_card_id INTEGER NOT NULL REFERENCES job_cards(id) ON DELETE CASCADE,
          printed_by INTEGER REFERENCES users(id),
          printed_at TIMESTAMPTZ DEFAULT NOW()
        )`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_material_slip_prints_card ON material_slip_prints(job_card_id)`);

      // Plating is tracked per JOB CARD, not per order item. An item over 50
      // pieces runs as several cards and their batches reach the plater at
      // different times, so a single flag on the item could not record the
      // second consignment while the first was out.
      await pool.query(`ALTER TABLE plating_trip_items ADD COLUMN IF NOT EXISTS job_card_id INTEGER REFERENCES job_cards(id) ON DELETE SET NULL`);
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS plating_status TEXT`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_plating_trip_items_card ON plating_trip_items(job_card_id)`);
      // Backfill only where it is unambiguous — an item with exactly one card.
      // Items with several cards are history; their live state is carried by
      // the item flag until their next trip, which will name a card.
      await pool.query(`
        UPDATE plating_trip_items pti SET job_card_id = (
          SELECT j.id FROM job_cards j WHERE j.order_item_id = pti.order_item_id)
         WHERE pti.job_card_id IS NULL
           AND (SELECT COUNT(*) FROM job_cards j WHERE j.order_item_id = pti.order_item_id) = 1`);
      await pool.query(`
        UPDATE job_cards j SET plating_status = oi.plating_status
          FROM order_items oi
         WHERE oi.id = j.order_item_id
           AND j.plating_status IS NULL AND oi.plating_status IS NOT NULL
           AND (SELECT COUNT(*) FROM job_cards x WHERE x.order_item_id = oi.id) = 1`);

      // Cards that already drew fins carry the new flag as FALSE, so the guard
      // above would not have protected them — a second QC settle would have
      // deducted again. Backfilled from the ledger, which names the card in the
      // note it writes. Idempotent: it only ever sets the flag TRUE.
      await pool.query(`
        UPDATE job_cards jc SET fins_deducted = TRUE
         WHERE COALESCE(jc.fins_deducted, FALSE) = FALSE
           AND EXISTS (SELECT 1 FROM inventory_transactions t
                        WHERE t.notes LIKE '%Fins by tube length%'
                          AND t.notes LIKE '%(JC ' || jc.job_card_no || ')%')`);

      // Orders closed by a partial dispatch before the order status became
      // card-aware: 'dispatched' while some of their job cards were still on
      // the floor. Five such orders on 23 Sep 2026, ORD-045-26 with six cards
      // still running — invisible on every dashboard and missing from the
      // Accounts outstanding total. Guarded on the same condition the fix now
      // computes, so it is idempotent and corrects nothing that is genuinely
      // finished. A card parked in Finished Goods is not "still running".
      await pool.query(`
        UPDATE orders o SET status='partially_dispatched'
         WHERE o.status='dispatched'
           AND EXISTS (SELECT 1 FROM job_cards j WHERE j.order_id=o.id
                        AND j.status IN ('dispatched','resolved_dispatched','repaired_dispatched'))
           AND EXISTS (SELECT 1 FROM job_cards j WHERE j.order_id=o.id
                        AND j.status NOT IN ('dispatched','resolved_dispatched','repaired_dispatched')
                        AND NOT (j.status='qc_approved' AND j.qc_route='finished_goods'
                                 AND COALESCE(j.qc_dispatch_qty,0)=0))`);

      // Spring-gauge wire was named "FeCrAl 80:20 Kanthal D" on all 21 items.
      // Kanthal D IS FeCrAl, but "80/20" is a nichrome designation and does not
      // belong on it — and the job card wire sheet uses "80/20" to mean three
      // specific spools that really are nichrome (implied resistivity 1.07
      // against 1.47 for the ordinary rows), so the same words meant two
      // different alloys in two places. Drops the 80:20 and adds the SWG the
      // bare gauge number was missing. Guarded on the exact old shape, so it is
      // idempotent and touches nothing else. item_code (SPR-KD-nn) is untouched
      // — that is what the deduction code matches on; the name is display only.
      await pool.query(`
        UPDATE inventory_items
           SET name = regexp_replace(name, '^Spring Gauge ([0-9]+) FeCrAl 80:20 Kanthal D$', 'Spring Gauge \\1 SWG FeCrAl Kanthal D')
         WHERE lower(trim(category)) = 'spring guage'
           AND name ~ '^Spring Gauge [0-9]+ FeCrAl 80:20 Kanthal D$'`);

      // A CAPA the owner decides isn't needed — the cause is already understood
      // and the fix agreed off the system. 'waived' is a fourth terminal status
      // rather than a flag on the query, so every gate that already asks "is a
      // CAPA open on this card?" (repair start, production hold, the sibling
      // release) clears at once, and the reason stays on the report itself.
      await pool.query(`ALTER TABLE capa_reports ADD COLUMN IF NOT EXISTS waived_by INTEGER REFERENCES users(id)`);
      await pool.query(`ALTER TABLE capa_reports ADD COLUMN IF NOT EXISTS waived_at TIMESTAMPTZ`);
      await pool.query(`ALTER TABLE capa_reports ADD COLUMN IF NOT EXISTS waive_reason TEXT`);
      await pool.query(`ALTER TABLE capa_reports DROP CONSTRAINT IF EXISTS capa_reports_status_check`);
      await pool.query(`ALTER TABLE capa_reports ADD CONSTRAINT capa_reports_status_check
        CHECK (status IN ('open','awaiting_approval','approved','waived'))`);

      // A reused order item carries the source item's BOM. Until 24 Sep 2026 it
      // carried the source's TOTALS unscaled, so a BOM sized for 22 pieces
      // landed on a 12-piece item. Two columns fix the two halves of that:
      // copied_from_item_id records the reuse (nothing in the schema did), and
      // bom_review makes design's check of the carried BOM compulsory.
      // bom_review is NULL by default — only items that actually need a look are
      // set to 'needed', so no open order jams on the migration.
      await pool.query(`ALTER TABLE order_items ADD COLUMN IF NOT EXISTS copied_from_item_id INTEGER`);
      await pool.query(`ALTER TABLE order_items ADD COLUMN IF NOT EXISTS bom_review TEXT`);
      await pool.query(`ALTER TABLE order_items ADD COLUMN IF NOT EXISTS bom_review_reason TEXT`);
      await pool.query(`ALTER TABLE order_items ADD COLUMN IF NOT EXISTS bom_review_by INTEGER REFERENCES users(id)`);
      await pool.query(`ALTER TABLE order_items ADD COLUMN IF NOT EXISTS bom_review_at TIMESTAMPTZ`);

      // Rework inventory (owner, 27 Sep 2026). One bin per inventory item —
      // pieces recovered at QC that are reusable after rework — kept BESIDE
      // normal stock so nothing that reads current_stock counts them. The bin
      // row exists only while its count is above zero; its moves keep the
      // history. A BOM line's rework_qty is the portion of its total drawn from
      // the bin; rework_deducted is how much of that has actually been taken.
      // The stock ledger and its type CHECK are deliberately untouched: rework
      // moves have their own table, so 'ledger total = current stock' holds.
      await pool.query(`
        CREATE TABLE IF NOT EXISTS inventory_rework_bins (
          item_id INTEGER PRIMARY KEY REFERENCES inventory_items(id) ON DELETE CASCADE,
          qty NUMERIC NOT NULL DEFAULT 0 CHECK (qty >= 0),
          created_at TIMESTAMPTZ DEFAULT NOW(),
          updated_at TIMESTAMPTZ DEFAULT NOW()
        )`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS inventory_rework_moves (
          id SERIAL PRIMARY KEY,
          item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
          kind TEXT NOT NULL CHECK (kind IN ('deposit','draw','return','reversal','scrap')),
          qty NUMERIC NOT NULL CHECK (qty > 0),
          bin_after NUMERIC NOT NULL,
          order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL,
          order_item_id INTEGER REFERENCES order_items(id) ON DELETE SET NULL,
          job_card_id INTEGER REFERENCES job_cards(id) ON DELETE SET NULL,
          order_code TEXT, job_card_no TEXT, drawing_number TEXT, notes TEXT,
          created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TIMESTAMPTZ DEFAULT NOW()
        )`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_rework_moves_item ON inventory_rework_moves(item_id, created_at DESC)`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_rework_moves_card ON inventory_rework_moves(job_card_id)`);
      await pool.query(`ALTER TABLE order_item_inventory ADD COLUMN IF NOT EXISTS rework_qty NUMERIC NOT NULL DEFAULT 0`);
      await pool.query(`ALTER TABLE order_item_inventory ADD COLUMN IF NOT EXISTS rework_deducted NUMERIC NOT NULL DEFAULT 0`);

      // Enable Row-Level Security on every public table. The app connects as a
      // BYPASSRLS role so this changes nothing for it — it only blocks Supabase's
      // auto-generated public REST API (anon key), which this app doesn't use.
      // No policies are defined: deny-by-default. Covers future tables too.
      const rlsOff = await pool.query(
        `SELECT tablename FROM pg_tables WHERE schemaname='public' AND NOT rowsecurity`);
      for (const { tablename } of rlsOff.rows) {
        await pool.query(`ALTER TABLE "${tablename}" ENABLE ROW LEVEL SECURITY`);
      }
      if (rlsOff.rows.length) console.log(`RLS enabled on ${rlsOff.rows.length} table(s)`);

      // Short close, once (owner, 30 Sep 2026): a PO short-closed before the
      // short-closed balance left its total kept the full ordered value and sat
      // at QC pending with nothing left to check (P PHE 22). Settle every such
      // PO with the same code the app now uses. Its own try, and the flag is
      // written only after it succeeds, so a failure retries next start and can
      // never stop anything else here.
      try {
        const done = await pool.query(`SELECT 1 FROM app_flags WHERE key='po_short_close_settled_v1'`);
        if (!done.rowCount) {
          const { recomputePoTotals, settlePoStatus } = require('../lib/poSettle');
          const scDb = getDB();
          const { rows: scPos } = await pool.query(
            `SELECT DISTINCT po.id, po.po_number, po.grand_total, po.delivery_status
               FROM purchase_orders po JOIN purchase_order_items poi ON poi.po_id = po.id
              WHERE poi.short_closed`);
          for (const p of scPos) {
            const { grandTotal } = await recomputePoTotals(scDb, p.id);
            const state = await settlePoStatus(scDb, p.id);
            await pool.query(
              `INSERT INTO activity_log (activity_type, description) VALUES ('po_short_close_settled', $1)`,
              [`${p.po_number}: short-closed balance taken off the PO — total ₹${p.grand_total} → ₹${grandTotal}; ${p.delivery_status} → ${state}.`]);
            console.log(`[short-close] ${p.po_number}: ₹${p.grand_total} -> ₹${grandTotal}, now ${state}`);
          }
          await pool.query(`INSERT INTO app_flags (key) VALUES ('po_short_close_settled_v1') ON CONFLICT DO NOTHING`);
        }
      } catch (e) {
        console.error('[short-close] one-time settle failed (will retry next start):', e.message);
      }

      // Inventory QC (owner, 6 Oct 2026). Product QC → Inventory QC → Dispatch:
      // the rest of a card's list is taken when it completes its last stage
      // (last_stage_taken_at — once per card), Product QC records where the
      // pieces go (qc_route / qty, plus the FG location and split note it used
      // to apply at once), and Inventory QC reviews and corrects everything the
      // card took, then sends it on. inventory_qc_at marks the final change to
      // the card's inventory, ever. Each statement simple and idempotent.
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS last_stage_taken_at TIMESTAMPTZ`);
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS product_qc_at TIMESTAMPTZ`);
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS product_qc_by INTEGER`);
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS inventory_qc_at TIMESTAMPTZ`);
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS inventory_qc_by INTEGER`);
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS qc_fg_location TEXT`);
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS qc_split_notes TEXT`);
      // The new card status 'inventory_qc' is allowed by job_cards_status_check
      // above (with the order statuses), which is re-applied on every boot.
      // Inventory QC reads a card's own stock movements by this column.
      await pool.query(`CREATE INDEX IF NOT EXISTS inventory_transactions_job_card ON inventory_transactions (job_card_id)`);

      // Terminal pins per job card (owner, 6 Oct 2026; lib/terminals.js). Each
      // card has its own pin rows — the list's 'Terminal Pin' lines for its
      // share by default, or what design changed for that card — taken at the
      // card's last stage with source 'terminal'. A pin short of stock holds the
      // card's slip (terminals_short_at) until the owner or Design / QC presses
      // OK (terminals_ok_*). Each statement simple and idempotent.
      await pool.query(`
        CREATE TABLE IF NOT EXISTS job_card_terminals (
          id SERIAL PRIMARY KEY,
          job_card_id INTEGER NOT NULL REFERENCES job_cards(id) ON DELETE CASCADE,
          inventory_item_id INTEGER NOT NULL REFERENCES inventory_items(id),
          qty NUMERIC NOT NULL DEFAULT 0,
          source TEXT NOT NULL DEFAULT 'list',
          updated_by INTEGER,
          updated_at TIMESTAMPTZ DEFAULT NOW()
        )`);
      await pool.query(`CREATE INDEX IF NOT EXISTS job_card_terminals_card ON job_card_terminals (job_card_id)`);
      // One row per pin per card — two first reads at once must not double a pin.
      await pool.query(`DELETE FROM job_card_terminals a USING job_card_terminals b
        WHERE a.job_card_id = b.job_card_id AND a.inventory_item_id = b.inventory_item_id AND a.id > b.id`);
      await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS job_card_terminals_card_item ON job_card_terminals (job_card_id, inventory_item_id)`);
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS terminals_short_at TIMESTAMPTZ`);
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS terminals_ok_by INTEGER`);
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS terminals_ok_at TIMESTAMPTZ`);
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS terminals_ok_note TEXT`);

      // Customer query on PART of a job card (owner, 6 Oct 2026): "out of 50
      // nos only 3 are coming back". qty = pieces affected, qty_of = the pieces
      // that had gone out on the card when the query was raised (so the query
      // reads "3 of 50 pcs" for good), split_job_card_id = the -Q<n> card the
      // affected pieces were split off into, when fewer than all were affected.
      // Older queries keep NULL = the whole card. Each statement simple and idempotent.
      await pool.query(`ALTER TABLE customer_queries ADD COLUMN IF NOT EXISTS qty INTEGER`);
      await pool.query(`ALTER TABLE customer_queries ADD COLUMN IF NOT EXISTS qty_of INTEGER`);
      await pool.query(`ALTER TABLE customer_queries ADD COLUMN IF NOT EXISTS split_job_card_id INTEGER`);

      // "Don't add to inventory" on a PO (owner, 7 Oct 2026 — P PHE 46): QC
      // passes the goods and Payments Due bills them, but no stock is added.
      await pool.query(`ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS no_stock BOOLEAN NOT NULL DEFAULT FALSE`);

      // Terminal pins marked in Change pins to come from the rework bin (owner,
      // 8 Oct 2026). NULL = nothing marked for this card.
      await pool.query(`ALTER TABLE job_card_terminals ADD COLUMN IF NOT EXISTS rework_qty NUMERIC`);

      // Terminal pins leave stock at Spot (stage 4) from 8 Oct 2026 (owner):
      // when, and exactly what, so unticking Spot can put it back.
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS pins_taken_at TIMESTAMPTZ`);
      await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS pins_taken JSONB`);

      // A replacement is a NEW ORDER (owner, 8 Oct 2026): the order names the
      // query it replaces, the query names the order.
      await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS replacement_query_id INTEGER`);
      await pool.query(`ALTER TABLE customer_queries ADD COLUMN IF NOT EXISTS replacement_order_id INTEGER`);
    // Finished goods first in, first out (owner, 9 Oct 2026): which store
    // intakes a finished-goods card's pieces came from — [{ log_id, job_card_no,
    // order_code, qty }] — so its fins go by those job cards' tube lengths.
    await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS fg_batches JSONB`);
    // Stage 3 coil typed in grams (owner, 9 Oct 2026): 'g' marks such a row;
    // coil_weight and the Stage 3 scrap stay in kg.
    await pool.query(`ALTER TABLE production_checklist ADD COLUMN IF NOT EXISTS coil_unit TEXT`);
    // Made wrongly in production → replacement order (owner, 9 Oct 2026): the
    // card's plan (what becomes of the heaters made), the two orders linked, and
    // a store intake whose pieces are single elements of a multi-element card.
    await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS replace_plan JSONB`);
    await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS replacement_of_order_id INTEGER`);
    await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS replaced_by_order_id INTEGER`);
    await pool.query(`ALTER TABLE finished_goods_log ADD COLUMN IF NOT EXISTS elements_per_piece INTEGER`);
    // Brazing rings taken at Stage 15 from the job card (owner, 10 Oct 2026):
    // when, and exactly what — so unticking Brazing gives that back.
    await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS rings_taken_at TIMESTAMPTZ`);
    await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS rings_taken JSONB`);
    // Items bought as a set (owner, 10 Oct 2026): the other parts of each set.
    // Seeded once, when the table is first made empty: each M6 heavy terminal
    // pin comes with 1 HV nut and 2 HV washers.
    await pool.query(`CREATE TABLE IF NOT EXISTS inventory_set_components (
      set_item_id INTEGER NOT NULL REFERENCES inventory_items(id),
      component_item_id INTEGER NOT NULL REFERENCES inventory_items(id),
      qty_per_set NUMERIC NOT NULL CHECK (qty_per_set > 0),
      PRIMARY KEY (set_item_id, component_item_id))`);
    {
      const n = await pool.query('SELECT COUNT(*)::int AS n FROM inventory_set_components');
      if (n.rows[0].n === 0) {
        await pool.query(`INSERT INTO inventory_set_components (set_item_id, component_item_id, qty_per_set)
          SELECT s.id, c.id, v.per FROM inventory_items s
            CROSS JOIN (VALUES ('NUT-HV-M6-07', 1), ('WSH-HV-07', 2)) AS v(code, per)
            JOIN inventory_items c ON UPPER(TRIM(c.item_code)) = v.code
           WHERE UPPER(TRIM(s.item_code)) IN ('TP-HV-M6XM3','TP-HV-M6XM4','TP-HV-M6XM5')
          ON CONFLICT DO NOTHING`);
      }
    }
    // Heater fittings on an Xin1 item (owner, 12 Oct 2026): ["pocket", "cap",
    // "short_patti", "gasket", "thermostat"] — lib/heaterFittings.js.
    await pool.query(`ALTER TABLE order_items ADD COLUMN IF NOT EXISTS fittings JSONB`);
    // Purchase material rejected → sent back to the supplier for repair instead
    // of a debit note (owner, 16 Oct 2026): the item is un-received and the PO
    // goes back to its original numbers; it is received and QC'd again on return.
    await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS repair_sent_at TIMESTAMPTZ`);
    await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS repair_reason TEXT`);
    // A packaging charge a supplier adds WITHOUT GST (owner, 16 Oct 2026): added
    // to the PO total after GST, and owed in full on Payments Due.
    await pool.query(`ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS packaging_no_gst NUMERIC DEFAULT 0`);
    // A Cap heater's sleeve, taken by its weight at Brazing (owner, 12 Oct 2026):
    // when, and exactly what — so unticking Brazing gives that back.
    await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS sleeve_taken_at TIMESTAMPTZ`);
    await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS sleeve_taken JSONB`);
    // The app-made inventory job card of a Finished Goods order (owner, 13 Oct
    // 2026): what it was made with — stamping, fixture, the store stock it was
    // cut from — kept with the card (lib/fgCardRender.js).
    await pool.query(`ALTER TABLE job_cards ADD COLUMN IF NOT EXISTS fg_card JSONB`);
    // Terminal pin groups (owner, 26 Oct 2026; lib/terminalGroups.js): every
    // 'Terminal Pin' item names its group — 'regular', 'one_side_threaded' or
    // 'no_thread' — chosen when the item is added; a job card picks its pins
    // from its own group only. The existing pins were given theirs once.
    await pool.query(`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS terminal_group TEXT`);
    // Ship To on a purchase order (owner, 30 Oct 2026): { name, address, gstin,
    // contact } when the supplier delivers to another company; NULL = to us.
    await pool.query(`ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS ship_to JSONB`);

    // Logged-in devices and new-device approval (owner, 11 Nov 2026) — see
    // lib/sessions.js. A device is a browser's phe_device cookie, per account:
    // new | pending (asked the owner) | approved | refused | removed. A session
    // is one login; the pass names it, and the owner can end it.
    await pool.query(`CREATE TABLE IF NOT EXISTS user_devices (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      device_id TEXT NOT NULL,
      label TEXT,
      user_agent TEXT,
      last_ip TEXT,
      status TEXT NOT NULL DEFAULT 'new',
      request_token TEXT,
      requested_at TIMESTAMPTZ,
      decided_at TIMESTAMPTZ,
      decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_login_at TIMESTAMPTZ,
      UNIQUE (user_id, device_id)
    )`);
    await pool.query(`CREATE TABLE IF NOT EXISTS user_sessions (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      device_row_id INTEGER REFERENCES user_devices(id) ON DELETE SET NULL,
      label TEXT,
      ip TEXT,
      last_ip TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ NOT NULL,
      ended_at TIMESTAMPTZ,
      ended_reason TEXT,
      ended_by INTEGER REFERENCES users(id) ON DELETE SET NULL
    )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS user_sessions_device_idx ON user_sessions (device_row_id)`);

    // Drawings to make (owner, 14 Nov 2026; lib/drawings/agent.js). A drawing the
    // app drew and the owner approved keeps its frozen spec on its row: her
    // answers, the figures and the sheet exactly as approved, so it can be shown
    // or re-drawn without recomputing. NULL on every uploaded drawing.
    await pool.query(`ALTER TABLE order_drawings ADD COLUMN IF NOT EXISTS agent_spec JSONB`);
    // Her standing answers to the drawing agent, one row per ruling — e.g.
    // 'fitting:ceramic_nut' once she has confirmed that set's fitting order, so
    // later sheets for it no longer print TO CONFIRM.
    await pool.query(`CREATE TABLE IF NOT EXISTS drawing_rulings (
      key TEXT PRIMARY KEY,
      value JSONB NOT NULL,
      set_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      set_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    // Payroll: a worker marked "Left" on a month is paid for the days worked
    // only — no Sundays or holidays (owner, 1 Dec 2026).
    await pool.query(`ALTER TABLE payroll_lines ADD COLUMN IF NOT EXISTS left_job BOOLEAN NOT NULL DEFAULT FALSE`);
    // Adjustments on a PO (owner, 18 Nov 2026): earlier costs that were to be
    // borne by the other party, settled on this PO — + when the supplier bore a
    // cost that was ours (we pay more), − when we bore one that was theirs (we
    // pay less). Added to the total after GST (no tax on it), never to an
    // item's cost, and owed with the first delivery on Payments Due.
    await pool.query(`CREATE TABLE IF NOT EXISTS purchase_order_adjustments (
      id SERIAL PRIMARY KEY,
      po_id INTEGER NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
      amount NUMERIC(12,2) NOT NULL CHECK (amount <> 0),
      reason TEXT NOT NULL,
      ref_po_id INTEGER REFERENCES purchase_orders(id) ON DELETE SET NULL,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_po_adjustments_po ON purchase_order_adjustments(po_id)`);

    // A unit conversion saved once per item, for a PO unit with no fixed
    // factor (owner, 23 Dec 2026: "1 kg = 25 ft", "1 set = 1 pc"). Every later
    // PO line in that unit converts by itself at QC. unit_key is the unit's
    // group (kg = kgs = kilo), unit_label how it was written.
    await pool.query(`CREATE TABLE IF NOT EXISTS inventory_unit_conversions (
      id SERIAL PRIMARY KEY,
      item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
      unit_key TEXT NOT NULL,
      unit_label TEXT NOT NULL,
      stock_per_unit NUMERIC NOT NULL CHECK (stock_per_unit > 0),
      updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (item_id, unit_key)
    )`);
    // What a QC actually put into stock in the item's unit, and how it was
    // converted — the PO line shows these instead of working them out again.
    await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS stock_qty_in NUMERIC`);
    await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS conversion_note TEXT`);

    // The issued material slip photographed at Inventory QC (owner, 30 Dec
    // 2026): what was read from it, and what QC approved. 'read' waits for
    // approval; a newer photo marks the older one 'replaced'.
    await pool.query(`CREATE TABLE IF NOT EXISTS inventory_qc_sheets (
      id SERIAL PRIMARY KEY,
      job_card_id INTEGER NOT NULL REFERENCES job_cards(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK (status IN ('read','applied','replaced','skipped')),
      file_path TEXT,
      file_name TEXT,
      read_json JSONB,
      skip_reason TEXT,
      applied_changes JSONB,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      applied_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      applied_at TIMESTAMPTZ
    )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_iqc_sheets_card ON inventory_qc_sheets(job_card_id, created_at DESC)`);

    // Electronic Delivery Challans (owner, 31 Dec 2026): goods sent without a
    // tax invoice — at dispatch, or for anything else (purchase, job work,
    // returns). Numbered EDC-PHE-NN/26-27 per financial year; never deleted,
    // only cancelled, so the numbers never skip. lib/challans.js.
    await pool.query(`CREATE TABLE IF NOT EXISTS delivery_challans (
      id SERIAL PRIMARY KEY,
      challan_no TEXT NOT NULL UNIQUE,
      fy TEXT NOT NULL,
      seq INTEGER NOT NULL,
      challan_date DATE NOT NULL,
      status TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('issued','cancelled')),
      kind TEXT NOT NULL CHECK (kind IN ('dispatch','standalone')),
      job_card_id INTEGER REFERENCES job_cards(id) ON DELETE SET NULL,
      order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL,
      query_id INTEGER REFERENCES customer_queries(id) ON DELETE SET NULL,
      customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
      supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
      po_id INTEGER REFERENCES purchase_orders(id) ON DELETE SET NULL,
      card_status_at_issue TEXT,
      consignee_name TEXT NOT NULL,
      consignee_address TEXT,
      consignee_gstin TEXT,
      place_of_supply TEXT,
      transporter TEXT,
      lr_no TEXT,
      vehicle_no TEXT,
      eway_bill_no TEXT,
      packages TEXT,
      reason TEXT NOT NULL CHECK (reason IN ('job_work','return_replacement','not_for_sale','others')),
      reason_other TEXT,
      details TEXT,
      lines JSONB NOT NULL,
      total_value NUMERIC(14,2) NOT NULL DEFAULT 0,
      needs_owner_ok BOOLEAN NOT NULL DEFAULT FALSE,
      owner_ok_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      owner_ok_at TIMESTAMPTZ,
      cancel_reason TEXT,
      cancelled_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      cancelled_at TIMESTAMPTZ,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (fy, seq)
    )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_challans_card ON delivery_challans(job_card_id) WHERE job_card_id IS NOT NULL`);
    // Which purchase order a purchase challan is for, and where the card stood
    // when its challan was made (goods can leave before QC is done in the app).
    await pool.query(`ALTER TABLE delivery_challans ADD COLUMN IF NOT EXISTS po_id INTEGER REFERENCES purchase_orders(id) ON DELETE SET NULL`);
    await pool.query(`ALTER TABLE delivery_challans ADD COLUMN IF NOT EXISTS card_status_at_issue TEXT`);
    // Images the app prints that are not kept in the code — the authorised
    // signatory's stamp on the delivery challan (owner, 31 Dec 2026).
    await pool.query(`CREATE TABLE IF NOT EXISTS app_assets (
      key TEXT PRIMARY KEY,
      mime TEXT NOT NULL,
      data BYTEA NOT NULL,
      updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    // ── Plating challans (owner, 31 Dec 2026) ────────────────────────────────
    // Goods going to a plater leave on a returnable delivery challan, made when
    // production ticks "In Plating" (or by accounts from Delivery Challans);
    // the porter's money goes into the Account Statement from that challan, and
    // the return trip is entered at "Plating Completed". The plater list moves
    // into the database so each plater's address and GSTIN print on the challan.
    await pool.query(`CREATE TABLE IF NOT EXISTS plating_vendors (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      address TEXT,
      gstin TEXT,
      place_of_supply TEXT,
      phone TEXT,
      one_way BOOLEAN NOT NULL DEFAULT FALSE,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    // The six platers of the old fixed list ("Palsto Coat" was a misspelling of
    // Plasto Coat). Peena Traders keeps Teflon goods for good (one way) and its
    // address is already on the supplier list. Seeded once — ON CONFLICT keeps
    // whatever the owner or accounts change later.
    await pool.query(`INSERT INTO plating_vendors (name, one_way) VALUES
      ('A S Plating', FALSE), ('Aesha Plating', FALSE), ('Accurate Plater', FALSE),
      ('Akshar Enterprise', FALSE), ('Plasto Coat', FALSE), ('Peena Traders', TRUE)
      ON CONFLICT (name) DO NOTHING`);
    await pool.query(`UPDATE plating_vendors v SET address = s.address, gstin = s.gst_no, phone = COALESCE(v.phone, s.phone)
      FROM suppliers s WHERE v.name = 'Peena Traders' AND s.name = 'Peena Traders' AND v.address IS NULL AND v.gstin IS NULL`);
    await pool.query(`UPDATE production_checklist SET worker_name = 'Plasto Coat' WHERE stage_no = 16 AND worker_name = 'Palsto Coat'`);
    await pool.query(`DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'delivery_challans_kind_check'
                  AND pg_get_constraintdef(oid) NOT LIKE '%plating%') THEN
        ALTER TABLE delivery_challans DROP CONSTRAINT delivery_challans_kind_check;
        ALTER TABLE delivery_challans ADD CONSTRAINT delivery_challans_kind_check CHECK (kind IN ('dispatch','standalone','plating'));
      END IF;
    END $$`);
    await pool.query(`ALTER TABLE delivery_challans ADD COLUMN IF NOT EXISTS returnable BOOLEAN NOT NULL DEFAULT FALSE`);
    await pool.query(`ALTER TABLE delivery_challans ADD COLUMN IF NOT EXISTS returned_on DATE`);
    await pool.query(`ALTER TABLE delivery_challans ADD COLUMN IF NOT EXISTS plating_vendor_id INTEGER REFERENCES plating_vendors(id) ON DELETE SET NULL`);
    await pool.query(`ALTER TABLE plating_trips ADD COLUMN IF NOT EXISTS challan_id INTEGER REFERENCES delivery_challans(id) ON DELETE SET NULL`);
    await pool.query(`ALTER TABLE plating_trips ADD COLUMN IF NOT EXISTS vehicle_no TEXT`);
    // 'challan' = entered with the plating challan flow (stage 16/17 or Delivery
    // Challans) — undone there, never by deleting the Account Statement line.
    await pool.query(`ALTER TABLE plating_trips ADD COLUMN IF NOT EXISTS made_from TEXT`);
    await pool.query(`ALTER TABLE plating_trip_items ADD COLUMN IF NOT EXISTS qty NUMERIC`);
    // Which challan a card went out / came back on, and cards with no order item can travel too.
    await pool.query(`ALTER TABLE plating_trip_items ADD COLUMN IF NOT EXISTS challan_id INTEGER REFERENCES delivery_challans(id) ON DELETE SET NULL`);
    await pool.query(`ALTER TABLE plating_trip_items ALTER COLUMN order_item_id DROP NOT NULL`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_plating_trips_challan ON plating_trips(challan_id) WHERE challan_id IS NOT NULL`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_plating_trip_items_card ON plating_trip_items(job_card_id) WHERE job_card_id IS NOT NULL`);

      // Seed default users only on first run (empty table)
      const { rows } = await pool.query('SELECT COUNT(*) AS c FROM users');
      if (parseInt(rows[0].c, 10) === 0) {
        const hash = bcrypt.hashSync('PHE@2024', 10);
        const seeds = [
          ['Mitesh / Vama Shah', 'owner',      hash, 'owner'],
          ['Admin',              'admin',       hash, 'admin'],
          ['Accounts Manager',   'accounts',    hash, 'accounts'],
          ['Design / QC',        'design',      hash, 'design'],
          ['Production Manager', 'production',  hash, 'production'],
        ];
        for (const [name, username, password_hash, role] of seeds) {
          await pool.query(
            `INSERT INTO users (name, username, password_hash, role, force_password_change)
             VALUES ($1, $2, $3, $4, 1)
             ON CONFLICT (username) DO NOTHING`,
            [name, username, password_hash, role]
          );
        }
        console.log('Default users seeded. Password: PHE@2024 (all users must change on first login)');
      }

      // ── "Ask Claude to do this" (owner, 1 Jan 2027; MARKETING_REQUESTS.md) ──────────────────────────────
      // marketing_requests: fixed actions the owner asks from the marketing dashboard; an agent on her Mac
      // does them and writes back the result. marketing_ticks: her "Done" ticks on lines only she can do.
      // Kept LAST and in its own try: every other migration has run by now, and a failure here is only
      // logged (it never sends initDB into its retry loop). No foreign keys. The partial unique index lets
      // only one open (waiting/working) request per target in, so two quick presses make one request.
      // The RLS sweep above runs before these tables exist on the first start, so RLS is turned on here.
      try {
        await pool.query(`
          CREATE TABLE IF NOT EXISTS marketing_requests (
            id           SERIAL PRIMARY KEY,
            kind         TEXT NOT NULL DEFAULT 'claude',
            action       TEXT NOT NULL,
            target       JSONB NOT NULL DEFAULT '{}'::jsonb,
            target_key   TEXT NOT NULL,
            inputs       JSONB NOT NULL DEFAULT '{}'::jsonb,
            title        TEXT NOT NULL,
            summary      TEXT NOT NULL,
            status       TEXT NOT NULL DEFAULT 'waiting',
            result       TEXT,
            proposal     JSONB,
            requested_by INTEGER,
            requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            picked_at    TIMESTAMPTZ,
            done_at      TIMESTAMPTZ,
            updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )`);
        await pool.query(`CREATE INDEX IF NOT EXISTS marketing_requests_status_idx ON marketing_requests (status, requested_at)`);
        await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS marketing_requests_open_target_idx
                            ON marketing_requests (target_key) WHERE status IN ('waiting', 'working')`);
        await pool.query(`
          CREATE TABLE IF NOT EXISTS marketing_ticks (
            id          SERIAL PRIMARY KEY,
            line_key    TEXT NOT NULL,
            fingerprint TEXT NOT NULL,
            ticked_by   INTEGER,
            ticked_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE (line_key, fingerprint)
          )`);
        await pool.query(`ALTER TABLE marketing_requests ENABLE ROW LEVEL SECURITY`);
        await pool.query(`ALTER TABLE marketing_ticks ENABLE ROW LEVEL SECURITY`);
      } catch (e) {
        console.error('Marketing requests tables: migration failed (everything else is migrated):', e.message);
      }

      // ── Campaign months (owner, 1 Jan 2027; MARKETING_CAMPAIGN_MONTHS.md) ──────────────────────────────
      // One row per campaign and month: every email of that month exactly as it would go (plan), written by
      // the Mac (scripts/outreach/campaign_month/month_sync.cjs). The owner approves it on the marketing
      // dashboard: her OK stores the plan_hash she saw and a copy of item_hashes ({item_id: sha256}); an email
      // may be scheduled only while its current hash is still the approved one. results = what the Gmail
      // agent did per email ({item_id: {state, at, note}}) plus gmail_scheduled_now. Same pattern as
      // social_plan. Kept last, in its own try, no foreign keys, RLS on here (the sweep above runs earlier).
      try {
        await pool.query(`
          CREATE TABLE IF NOT EXISTS campaign_months (
            month_key            TEXT PRIMARY KEY,
            campaign             TEXT NOT NULL,
            month                TEXT NOT NULL,
            title                TEXT,
            plan                 JSONB NOT NULL DEFAULT '{}'::jsonb,
            plan_hash            TEXT NOT NULL,
            item_hashes          JSONB NOT NULL DEFAULT '{}'::jsonb,
            status               TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'changes_requested')),
            approved_hash        TEXT,
            approved_item_hashes JSONB,
            approved_by          INTEGER,
            approved_at          TIMESTAMPTZ,
            change_note          TEXT,
            change_by            INTEGER,
            change_at            TIMESTAMPTZ,
            results              JSONB,
            updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )`);
        await pool.query(`ALTER TABLE campaign_months ENABLE ROW LEVEL SECURITY`);
      } catch (e) {
        console.error('Campaign months table: migration failed (everything else is migrated):', e.message);
      }

      // ── Debit notes: "No need to raise" (owner, 1 Jan 2027) ─────────────────
      // The owner can close a pending debit note with a reason; "Supplier
      // revised the bill" waits for accounts to attach the revised bill
      // (waiting_bill), which replaces the old bill on the PO — the old bill is
      // kept, marked CANCELLED (purchase_cancelled_bills). Own try: a failure
      // here skips nothing else.
      try {
        await pool.query(`DO $$ BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'purchase_debit_notes_status_check'
                           AND pg_get_constraintdef(oid) LIKE '%not_needed%') THEN
            ALTER TABLE purchase_debit_notes DROP CONSTRAINT IF EXISTS purchase_debit_notes_status_check;
            ALTER TABLE purchase_debit_notes ADD CONSTRAINT purchase_debit_notes_status_check
              CHECK (status IN ('pending', 'raised', 'waiting_bill', 'not_needed'));
          END IF;
        END $$`);
        await pool.query(`ALTER TABLE purchase_debit_notes
          ADD COLUMN IF NOT EXISTS closed_reason TEXT,
          ADD COLUMN IF NOT EXISTS closed_note TEXT,
          ADD COLUMN IF NOT EXISTS closed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS revised_bill_file TEXT,
          ADD COLUMN IF NOT EXISTS revised_bill_name TEXT`);
        await pool.query(`
          CREATE TABLE IF NOT EXISTS purchase_cancelled_bills (
            id              SERIAL PRIMARY KEY,
            po_id           INTEGER NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
            invoice_no      TEXT,
            file_path       TEXT NOT NULL,
            original_name   TEXT,
            original_path   TEXT,
            marked          BOOLEAN NOT NULL DEFAULT FALSE,
            replaced_by_file TEXT,
            replaced_by_name TEXT,
            debit_note_id   INTEGER,
            item_ids        INTEGER[],
            cancelled_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
            cancelled_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )`);
        await pool.query(`CREATE INDEX IF NOT EXISTS idx_pcb_po ON purchase_cancelled_bills(po_id)`);
        await pool.query(`ALTER TABLE purchase_cancelled_bills ENABLE ROW LEVEL SECURITY`);
      } catch (e) {
        console.error('Debit notes not-needed: migration failed (everything else is migrated):', e.message);
      }

      // ── Plater shipping address (owner, 1 Jan 2027) ──
      // The challan keeps the plater's bill address (with the GSTIN); where the
      // porter delivers can be different and prints as "Ship to".
      try {
        await pool.query(`ALTER TABLE plating_vendors ADD COLUMN IF NOT EXISTS shipping_address TEXT`);
        await pool.query(`ALTER TABLE delivery_challans ADD COLUMN IF NOT EXISTS ship_to_address TEXT`);
      } catch (e) {
        console.error('Plater shipping address: migration failed (everything else is migrated):', e.message);
      }

      // ── Raw Material QC Report photo at purchase QC, read by Claude (owner, 1 Jan 2027) ──
      // The photo, what was read from it, and the length of each piece for
      // tube bought in pieces (pieces × length into stock).
      try {
        await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS qc_report_file TEXT`);
        await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS qc_report_original_name TEXT`);
        await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS qc_report_read JSONB`);
        await pool.query(`ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS qc_piece_length_mm NUMERIC`);
      } catch (e) {
        console.error('Purchase QC report: migration failed (everything else is migrated):', e.message);
      }

      // ── Plater's saved payment QR (owner, 2 Jan 2027) ──
      // Saved once per plater; a Plating expense for that plater then needs only
      // the bill, and the QR shows in the owner's "Mark as paid" popup.
      try {
        await pool.query(`ALTER TABLE plating_vendors ADD COLUMN IF NOT EXISTS payment_qr_file TEXT`);
      } catch (e) {
        console.error('Plater payment QR: migration failed (everything else is migrated):', e.message);
      }

      // ── Attendance remarks copy for a payroll run (owner, 2 Jan 2027) ──
      // The ESSL report with accounts' remarks, read by Claude; the ticked
      // day changes applied onto the run's lines (applied_changes keeps them).
      try {
        await pool.query(`CREATE TABLE IF NOT EXISTS payroll_remarks_sheets (
          id SERIAL PRIMARY KEY,
          run_id INTEGER NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
          file_path TEXT,
          file_name TEXT,
          read_json JSONB,
          status TEXT NOT NULL DEFAULT 'read',
          applied_changes JSONB,
          created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          applied_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          applied_at TIMESTAMPTZ
        )`);
        await pool.query(`CREATE INDEX IF NOT EXISTS payroll_remarks_sheets_run ON payroll_remarks_sheets (run_id)`);
      } catch (e) {
        console.error('Payroll remarks copy: migration failed (everything else is migrated):', e.message);
      }

      // A worker's own full day (e.g. Twinkal 10:30–18:30, owner 2 Jan 2027):
      // her extra leave counts days with 30 min extra on top of it, and a
      // hand-made sheet's missed time inside it is cut by the hour.
      try {
        await pool.query(`ALTER TABLE employees ADD COLUMN IF NOT EXISTS full_day_start TEXT`);
        await pool.query(`ALTER TABLE employees ADD COLUMN IF NOT EXISTS full_day_end TEXT`);
        await pool.query(`ALTER TABLE payroll_lines ADD COLUMN IF NOT EXISTS early_leave_minutes NUMERIC NOT NULL DEFAULT 0`);
        await pool.query(`ALTER TABLE payroll_lines ADD COLUMN IF NOT EXISTS early_leave_deduction NUMERIC NOT NULL DEFAULT 0`);
      } catch (e) {
        console.error('Worker full day: migration failed (everything else is migrated):', e.message);
      }

      // Sunday pay (owner, 2 Jan 2027): a fixed worker who works a Sunday gets
      // +1 day's pay on top of the salary (that Sunday is paid double).
      try {
        await pool.query(`ALTER TABLE payroll_lines ADD COLUMN IF NOT EXISTS sunday_days NUMERIC NOT NULL DEFAULT 0`);
        await pool.query(`ALTER TABLE payroll_lines ADD COLUMN IF NOT EXISTS sunday_pay NUMERIC NOT NULL DEFAULT 0`);
      } catch (e) {
        console.error('Sunday pay: migration failed (everything else is migrated):', e.message);
      }

      console.log('Database connected');
      return; // success
    } catch (err) {
      console.error(`initDB attempt ${attempt}/${retries} failed: ${err.message}`);
      if (attempt === retries) {
        console.error('Failed to connect to database after all retries');
        throw err;
      }
      console.log(`Retrying in ${delayMs / 1000}s...`);
      await new Promise(res => setTimeout(res, delayMs));
    }
  }
}

async function logActivity(orderId, jobCardId, activityType, description, userId) {
  try {
    await pool.query(
      `INSERT INTO activity_log (order_id, job_card_id, activity_type, description, created_by)
       VALUES ($1, $2, $3, $4, $5)`,
      [orderId || null, jobCardId || null, activityType, description, userId]
    );
  } catch (err) {
    console.error('logActivity error:', err.message);
  }
}

module.exports = { getDB, initDB, logActivity };
