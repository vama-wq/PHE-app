const router = require('express').Router();
const { getDB, logActivity } = require('../db');
const { authenticate, authorize } = require('../middleware/auth');
const { notifyRole } = require('./notifications');
const { uploadEsslReport, uploadPayrollRemarks, deleteFromStorage, downloadFromStorage } = require('../middleware/upload');
const { readRemarks, proposeFromRemarks, remarkText } = require('../lib/attendanceRemarks');
const { parseEssl, matchEmployees, esslOtHours, lateInfo, SICK_STAY_DAYS, fullDayOf, fullDayExtraDays, hhmm } = require('../lib/esslParser');

// ── Payroll ───────────────────────────────────────────────────────────────────
// Worker groups and policies (confirmed by owner):
//  • labour            — paid present_days × daily_rate, no paid leave
//  • fixed_admin       — monthly salary ÷ 30/day, 8h standard day
//  • fixed_production  — monthly salary ÷ 30/day, 10h standard day
//  • OT for everyone   = ot_hours × (day pay ÷ 8)
//  • Fixed groups accrue +1 paid leave per month (carryforward; max 5 carried
//    into a new year; >7 leaves together flagged & excess unpaid)
//  • Admin: 16+ days in the month leaving at/after 18:30 earns ONE extra leave (owner, 2 Jan 2027)
//  • Leave usage is decided by the OWNER per worker each month (ask-each-month)
//  • Advances tracked per employee; deducted in the month's run
// Roles: accounts PREPARES (attendance only — never sees rates, amounts or
// bank details); OWNER reviews, approves and marks paid (salary day = 7th).

// Groups paid a fixed monthly salary (÷30/day maths). fixed_production_nl is a
// 10h production worker on fixed salary but with NO paid leave.
const FIXED_GROUPS = ['fixed_admin', 'fixed_production', 'fixed_production_nl'];
// Groups that accrue and can spend paid leave (fixed_production_nl does NOT)
const LEAVE_GROUPS = ['fixed_admin', 'fixed_production'];
const ALL_GROUPS = ['labour', 'fixed_admin', 'fixed_production', 'fixed_production_nl'];
// Paid leaves accrued per month by group (same pool, same carryforward). Admin
// also earns variable 6:30 sick credits on top; production gets a flat 2.
const MONTHLY_ACCRUAL = { fixed_admin: 1, fixed_production: 2 };
// Only Admin and Production (with leave) get petrol — labour and no-leave
// production never receive petrol reimbursement.
const PETROL_GROUPS = ['fixed_admin', 'fixed_production'];
// Every month counts as 30 days for ALL fixed groups — 31-day months and
// February too (owner, 2 Oct 2026; replaces the days-in-month basis used for
// July 2026, which stays as paid).
const MONTH_BASIS_DAYS = 30;
const basisDays = (_month, _group) => MONTH_BASIS_DAYS;
// Months whose late cuts the owner waived: no late-cut money (July 2026 was
// waived by zeroing the stored minutes; August 2026 waived 2 Oct 2026).
const LATE_CUT_WAIVED_MONTHS = ['2026-08'];
// OT hourly rate = day pay ÷ standard-hours: 8h for labour/admin, 10h for
// production (their day is 10h). Only labour + production-no-leave earn OT.
const OT_DIVISOR = 8;
const OT_DIVISOR_BY_GROUP = { labour: 8, fixed_admin: 8, fixed_production: 10, fixed_production_nl: 10 };
// Late-arrival cut is graduated (esslParser.lateInfo → late_cut_minutes); the
// money = cut minutes ÷ 60 × hourly rate (day pay ÷ OT divisor).
const MAX_CARRYFORWARD = 5;  // leaves carried into a new year
const MAX_TOGETHER = 7;      // more than this together → flag, excess unpaid

const isOwner = (req) => req.user.role === 'owner';
// Owner's decision (2 Sep 2026): accounts works the whole payroll and sees the
// same pay figures as the owner. Approve, mark-paid, carried-leave edits and
// deleting runs or workers stay owner-only (deletes confirmed 30 Sep 2026).
const seesPay = (req) => req.user.role === 'owner' || req.user.role === 'accounts';
const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;

// Salary maths — single source of truth. `holidays` = paid festival holidays in
// the run's month: labour gets +1 day's rate each. A holiday is never an absent
// day (the ESSL parse skips holiday dates like Sundays — owner, 2 Oct 2026), so
// fixed workers' absent days are all real absences and are cut in full.
// holidays: the month's paid holiday DATES (or just their number). line.joined_day
// (the worker's joining date, YYYY-MM-DD) and line.left_job decide what is paid
// (owner, 1 Dec 2026): nothing for days before joining — no holiday from before
// it, and for monthly staff not the Sundays/days before it either; a worker
// marked "Left" is paid for the days actually worked only (as chosen for Mukesh:
// no Sundays or holidays). OT, late cut and advance work as always.
function joinedThisMonth(line, month) {
  const j = line.joined_day;
  return j && month && String(j).slice(0, 7) >= month ? String(j) : null;
}
function computeLine(emp, line, holidays = 0, month = null) {
  const present = Number(line.present_days || 0);
  const absent = Number(line.absent_days || 0);
  const ot = Number(line.ot_hours || 0);
  const creditUsed = Number(line.leave_credit_used || 0);
  const left = !!line.left_job;
  const joinDay = joinedThisMonth(line, month);
  const hol = left ? 0 : Array.isArray(holidays)
    ? holidays.filter(d => !joinDay || String(d) >= joinDay).length
    : Math.max(Number(holidays) || 0, 0);
  // Only Admin and Production (with leave) get petrol
  const petrol = PETROL_GROUPS.includes(emp.worker_group) ? Number(line.petrol ?? emp.petrol_monthly ?? 0) : 0;
  const advance = Number(line.advance_deduction || 0);
  const otDiv = OT_DIVISOR_BY_GROUP[emp.worker_group] ?? OT_DIVISOR;
  // Graduated late cut: money = total cut minutes ÷ 60 × hourly (day pay ÷ otDiv).
  // Months the owner waived pay no late cut; the late days and minutes stay
  // on the line as a record of who was late.
  const lateCutMin = LATE_CUT_WAIVED_MONTHS.includes(month) ? 0 : Math.max(Number(line.late_cut_minutes || 0), 0);

  // Every money figure is rounded to the WHOLE RUPEE, and the total is the sum
  // of those rounded parts — so the grid, the export and the bank payment tie
  // out and the row adds up by hand. (daily_rate keeps paise: it's a rate, not
  // a payment.)
  const rnd = (n) => Math.round(Number(n) || 0);

  if (emp.worker_group === 'labour') {
    const rate = Number(line.daily_rate ?? emp.daily_rate ?? 0);
    const base = rnd(rate * present);
    const holidayPay = rnd(rate * hol);
    const otAmount = rnd((rate / otDiv) * ot);
    const lateDeduction = rnd((lateCutMin / 60) * (rate / otDiv));
    const adv = rnd(advance);
    return {
      daily_rate: rate, monthly_salary: null,
      base_pay: base, ot_amount: otAmount, absent_deduction: 0,
      holiday_pay: holidayPay, late_deduction: lateDeduction, early_leave_deduction: 0, sunday_pay: 0,
      petrol: 0, // labour never receives petrol
      advance_deduction: adv,
      total_payable: base + otAmount + holidayPay - adv - lateDeduction,
    };
  }
  // fixed_admin / fixed_production / fixed_production_nl
  const salary = Number(line.monthly_salary ?? emp.monthly_salary ?? 0);
  const perDay = salary / basisDays(month, emp.worker_group);
  // Holidays are already left out of absent_days, so every absent day counts
  const deductibleAbsent = Math.max(absent, 0);
  const chargedAbsent = Math.max(deductibleAbsent - creditUsed, 0);
  // Joined during this month: the days before the joining date (Sundays and
  // holidays among them too) are not paid; absences after it are cut as usual.
  const preDays = !left && joinDay && joinDay.slice(0, 7) === month ? Math.min(Number(joinDay.slice(8, 10)) - 1, basisDays(month, emp.worker_group)) : 0;
  // Left during this month: pay the days worked, nothing else.
  const absentDeduction = left
    ? Math.max(rnd(salary) - rnd(perDay * present), 0)
    : Math.min(rnd(perDay * (chargedAbsent + preDays)), rnd(salary));
  const otAmount = rnd((perDay / otDiv) * ot);
  const lateDeduction = rnd((lateCutMin / 60) * (perDay / otDiv));
  // Time missed inside the worker's own full day, from a hand-made sheet
  // (Twinkal, December 2026 — owner, 2 Jan 2027): cut by the hour.
  const earlyDeduction = rnd((Math.max(Number(line.early_leave_minutes || 0), 0) / 60) * (perDay / otDiv));
  // A Sunday worked: +1 day's pay on top of the salary, which already pays the
  // Sunday — so that Sunday is paid double (owner, 2 Jan 2027). Half day = ½.
  const sundayPay = rnd(perDay * Math.max(Number(line.sunday_days || 0), 0));
  const pet = rnd(petrol);
  const adv = rnd(advance);
  return {
    daily_rate: r2(perDay), monthly_salary: salary,
    base_pay: rnd(salary) - absentDeduction, ot_amount: otAmount, absent_deduction: absentDeduction,
    holiday_pay: 0, // fixed salary already covers the paid holiday
    late_deduction: lateDeduction, early_leave_deduction: earlyDeduction, sunday_pay: sundayPay,
    petrol: pet, advance_deduction: adv,
    total_payable: rnd(salary) - absentDeduction + otAmount + sundayPay + pet - adv - lateDeduction - earlyDeduction,
  };
}

// Count of paid festival holidays in a YYYY-MM month
async function paidHolidaysInMonth(db, month) {
  const row = await db.get(
    `SELECT COUNT(*)::int AS n FROM holidays WHERE paid=TRUE AND to_char(holiday_date,'YYYY-MM')=$1`, [month]);
  return Number(row.n);
}

// The paid holiday dates ('YYYY-MM-DD') in a month — the ESSL parse skips them
// so a holiday never counts as an absent day
async function paidHolidayDates(db, month) {
  const rows = await db.all(
    `SELECT to_char(holiday_date,'YYYY-MM-DD') AS d FROM holidays WHERE paid=TRUE AND to_char(holiday_date,'YYYY-MM')=$1`, [month]);
  return rows.map(r => r.d);
}

// Leave balance = sum of ledger deltas
async function leaveBalance(db, employeeId) {
  const row = await db.get(
    'SELECT COALESCE(SUM(delta),0) AS bal FROM employee_leave_ledger WHERE employee_id=$1', [employeeId]);
  return Number(row.bal);
}

// A DATE column as pg returns it (a Date at local midnight) or a string → YYYY-MM-DD.
const ymd = (d) => !d ? null : (d instanceof Date
  ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : String(d).slice(0, 10));

// Parse an ESSL PDF and turn it into per-line attendance for this run's
// employees. present from the report; for fixed groups absent = workingDays −
// present (unlisted days count as absent until the owner corrects); OT hours
// and 6:30 late-stays as counted; admin sick-credit weeks pre-filled as a
// suggestion. Returns { applied, unmatched, updates:[{employee_id,...}] }.
async function esslToAttendance(buffer, employees, workingDays, holidayDates = []) {
  const parsed = await parseEssl(buffer, { holidayDates });
  const { matched, unmatched } = matchEmployees(parsed.workers, employees);
  const empById = Object.fromEntries(employees.map(e => [e.id, e]));
  const updates = [];
  for (const [empId, agg] of matched) {
    const emp = empById[empId];
    // A worker who joined during the report's period: absences before the joining
    // date are dropped — those days are already unpaid (computeLine).
    const jd = ymd(emp.joined_on);
    const absent = jd && parsed.period?.from && jd > parsed.period.from
      ? (agg.absentDates || []).filter(d => d >= jd).length : agg.absent;
    updates.push({
      employee_id: empId,
      present_days: agg.present,
      // Deduct only the days the device actually marked Absent (Sundays already
      // excluded) — same for fixed and labour; never (working_days − present).
      absent_days: absent,
      // OT: labour (5:30 PM) + production-no-leave (7:00 PM); others 0
      ot_hours: esslOtHours(emp.worker_group, agg.outMinsList),
      // Sundays worked — fixed workers get +1 day's pay each (owner, 2 Jan 2027)
      sunday_days: FIXED_GROUPS.includes(emp.worker_group) ? (agg.sundays || 0) : 0,
      // Late arrivals past the group's threshold → graduated cut minutes
      ...(() => { const li = lateInfo(emp.worker_group, agg.inMinsList); return { late_days: li.lateDays, late_cut_minutes: li.cutMinutes }; })(),
      ...(() => {
        if (emp.worker_group !== 'fixed_admin') return { late_stay_days: 0, sick_credit_earned: 0 };
        // Her own full day (Twinkal, from Jan 2027): days with 30 min extra on
        // top of it; everyone else: days out at/after 18:30.
        const fd = fullDayOf(emp);
        const stays = fd ? fullDayExtraDays(agg.dayTimes, fd) : agg.lateStays;
        return { late_stay_days: stays, sick_credit_earned: stays >= SICK_STAY_DAYS ? 1 : 0 };
      })(),
    });
  }
  return { applied: updates.length, unmatched, period: parsed.period, updates };
}

// Write parsed attendance onto the run's lines (used by create + re-parse).
async function applyAttendanceUpdates(client, runId, updates, holidays = 0) {
  const runRow = await client.query('SELECT month FROM payroll_runs WHERE id=$1', [runId]);
  const runMonth = runRow.rows[0]?.month || null;
  for (const u of updates) {
    const { rows } = await client.query(
      `SELECT pl.*, e.worker_group AS eg, e.daily_rate AS e_rate, e.monthly_salary AS e_salary,
              e.petrol_monthly AS e_petrol, to_char(e.joined_on, 'YYYY-MM-DD') AS joined_day
       FROM payroll_lines pl JOIN employees e ON e.id = pl.employee_id
       WHERE pl.run_id=$1 AND pl.employee_id=$2`, [runId, u.employee_id]);
    const line = rows[0];
    if (!line) continue;
    const merged = {
      ...line,
      present_days: u.present_days, absent_days: u.absent_days,
      ot_hours: u.ot_hours, late_stay_days: u.late_stay_days, late_cut_minutes: u.late_cut_minutes,
      early_leave_minutes: 0,   // a fresh machine read starts again; the remarks copy is applied again
      sunday_days: u.sunday_days || 0,
    };
    const emp = { worker_group: line.worker_group, daily_rate: line.eg === 'labour' ? line.e_rate : null,
                  monthly_salary: line.e_salary, petrol_monthly: line.e_petrol };
    const pay = computeLine(emp, merged, holidays, runMonth);
    await client.query(
      `UPDATE payroll_lines SET present_days=$1, absent_days=$2, ot_hours=$3, late_stay_days=$4,
         sick_credit_earned=$5, long_leave_flag=$6, late_days=$7, late_cut_minutes=$8, late_deduction=$9,
         base_pay=$10, ot_amount=$11, absent_deduction=$12, holiday_pay=$13, total_payable=$14,
         early_leave_minutes=0, early_leave_deduction=0, sunday_days=$16, sunday_pay=$17
       WHERE id=$15`,
      [u.present_days, u.absent_days, u.ot_hours, u.late_stay_days, u.sick_credit_earned || 0,
       LEAVE_GROUPS.includes(line.worker_group) && Number(u.absent_days) > MAX_TOGETHER,
       u.late_days || 0, u.late_cut_minutes || 0, pay.late_deduction,
       pay.base_pay, pay.ot_amount, pay.absent_deduction, pay.holiday_pay, pay.total_payable, line.id,
       u.sunday_days || 0, pay.sunday_pay || 0]);
  }
}

// Re-price every line of an open run with the current rules, keeping the
// attendance, credits, petrol and advances as stored. Runs at the end of each
// save so a rule change (e.g. the 30-day month) reaches every worker's row,
// not only the rows just edited. Approval re-prices again before locking.
async function repriceRun(client, runId, holidays, month) {
  const { rows } = await client.query(
    `SELECT pl.*, e.daily_rate AS e_rate, e.monthly_salary AS e_salary, to_char(e.joined_on, 'YYYY-MM-DD') AS joined_day
       FROM payroll_lines pl JOIN employees e ON e.id = pl.employee_id WHERE pl.run_id=$1`, [runId]);
  for (const line of rows) {
    const emp = { worker_group: line.worker_group, daily_rate: line.worker_group === 'labour' ? line.e_rate : null,
                  monthly_salary: line.e_salary, petrol_monthly: line.petrol };
    const pay = computeLine(emp, line, holidays, month);
    await client.query(
      `UPDATE payroll_lines SET daily_rate=$1, base_pay=$2, ot_amount=$3, absent_deduction=$4, holiday_pay=$5,
         late_deduction=$6, total_payable=$7, early_leave_deduction=$9, sunday_pay=$10 WHERE id=$8`,
      [pay.daily_rate, pay.base_pay, pay.ot_amount, pay.absent_deduction, pay.holiday_pay,
       pay.late_deduction, pay.total_payable, line.id, pay.early_leave_deduction || 0, pay.sunday_pay || 0]);
  }
}

// Strip pay/bank fields for any role without payroll access. Owner and accounts
// both see everything; they are the only roles the payroll routes admit, so
// this is a safety net for a role added later, not a filter on accounts.
const ATTENDANCE_FIELDS = ['id', 'run_id', 'employee_id', 'worker_group', 'present_days', 'absent_days',
  'ot_hours', 'late_stay_days', 'late_days', 'long_leave_flag', 'remarks', 'name', 'active', 'left_job', 'joined_day', 'sunday_days'];
function visibleLine(line, owner) {
  if (owner) return line;
  return Object.fromEntries(Object.entries(line).filter(([k]) => ATTENDANCE_FIELDS.includes(k)));
}

// ── Employees ─────────────────────────────────────────────────────────────────
// Names of the people who actually work the floor, for the production
// checklist's worker dropdown. Any signed-in role may read it: it carries
// nothing but id, name and group — no rates, no balances, no bank details.
// Admin staff are left out; inactive workers are left out so a name that has
// left cannot be picked on a new card (what was recorded under it stays).
router.get('/workers', authenticate, async (req, res) => {
  const rows = await getDB().all(`
    SELECT id, TRIM(name) AS name, worker_group
      FROM employees
     WHERE active = TRUE AND worker_group <> 'fixed_admin'
     ORDER BY TRIM(name)`);
  res.json(rows);
});

router.get('/employees', authenticate, authorize('owner', 'accounts'), async (req, res) => {
  try {
    const rows = await getDB().all('SELECT * FROM employees ORDER BY worker_group, name');
    if (seesPay(req)) {
      const balances = await getDB().all(
        'SELECT employee_id, COALESCE(SUM(delta),0) AS bal FROM employee_leave_ledger GROUP BY employee_id');
      const balMap = Object.fromEntries(balances.map(b => [b.employee_id, Number(b.bal)]));
      return res.json(rows.map(e => ({ ...e, leave_balance: balMap[e.id] || 0 })));
    }
    // accounts enter worker master data (incl. salary + bank), but never see the
    // running financial state — advance balance and leave balance stay owner-only.
    res.json(rows.map(e => ({
      id: e.id, name: e.name, worker_group: e.worker_group, active: e.active, joined_on: e.joined_on,
      daily_rate: e.daily_rate, monthly_salary: e.monthly_salary, petrol_monthly: e.petrol_monthly,
      bank_ac_no: e.bank_ac_no, ifsc_code: e.ifsc_code, ac_holder_name: e.ac_holder_name, notes: e.notes,
      full_day_start: e.full_day_start, full_day_end: e.full_day_end,
    })));
  } catch (e) {
    console.error('employees list error:', e);
    res.status(500).json({ error: 'Failed to load employees' });
  }
});

// The worker's own full day (admin only): both times or neither, HH:MM.
function fullDayInput(body, group) {
  const given = body.full_day_start !== undefined || body.full_day_end !== undefined;
  const a = String(body.full_day_start || '').trim(), b = String(body.full_day_end || '').trim();
  if (!a && !b) return { given, start: null, end: null };
  if (group !== 'fixed_admin') return { given, start: null, end: null };
  const sa = hhmm(a), sb = hhmm(b);
  if (sa == null || sb == null || sb <= sa) return { error: 'Full day: give both times, e.g. 10:30 to 18:30' };
  const fmt = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  return { given, start: fmt(sa), end: fmt(sb) };
}

router.post('/employees', authenticate, authorize('owner', 'accounts'), async (req, res) => {
  try {
    const { name, worker_group, daily_rate, monthly_salary, petrol_monthly,
            bank_ac_no, ifsc_code, ac_holder_name, joined_on, notes } = req.body;
    if (!name?.trim()) return res.status(400).json({ error: 'Name is required' });
    const fdIn = fullDayInput(req.body, worker_group);
    if (fdIn.error) return res.status(400).json({ error: fdIn.error });
    if (!ALL_GROUPS.includes(worker_group)) {
      return res.status(400).json({ error: 'Pick a valid worker type' });
    }
    if (worker_group === 'labour' && !(Number(daily_rate) > 0)) {
      return res.status(400).json({ error: 'Daily rate is required for per-day labour' });
    }
    if (FIXED_GROUPS.includes(worker_group) && !(Number(monthly_salary) > 0)) {
      return res.status(400).json({ error: 'Monthly salary is required for fixed-salary workers' });
    }
    const r = await getDB().insert(
      `INSERT INTO employees (name, worker_group, daily_rate, monthly_salary, petrol_monthly,
         bank_ac_no, ifsc_code, ac_holder_name, joined_on, notes, created_by, full_day_start, full_day_end)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [name.trim(), worker_group,
       worker_group === 'labour' ? Number(daily_rate) : null,
       FIXED_GROUPS.includes(worker_group) ? Number(monthly_salary) : null,
       PETROL_GROUPS.includes(worker_group) ? (Number(petrol_monthly) || 0) : 0,
       (bank_ac_no || '').trim() || null, (ifsc_code || '').trim() || null, (ac_holder_name || '').trim() || null,
       joined_on || null, (notes || '').trim() || null, req.user.id, fdIn.start ?? null, fdIn.end ?? null]);
    res.status(201).json({ id: r.lastInsertRowid });
  } catch (e) {
    console.error('employee create error:', e);
    res.status(500).json({ error: 'Failed to add employee' });
  }
});

router.put('/employees/:id', authenticate, authorize('owner', 'accounts'), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid employee id' });
    const db = getDB();
    const emp = await db.get('SELECT * FROM employees WHERE id=$1', [id]);
    if (!emp) return res.status(404).json({ error: 'Employee not found' });
    const { name, worker_group, daily_rate, monthly_salary, petrol_monthly,
            bank_ac_no, ifsc_code, ac_holder_name, joined_on, notes, active } = req.body;
    const group = worker_group || emp.worker_group;
    if (!ALL_GROUPS.includes(group)) {
      return res.status(400).json({ error: 'Pick a valid worker type' });
    }
    const fdIn = fullDayInput(req.body, group);
    if (fdIn.error) return res.status(400).json({ error: fdIn.error });
    if (fdIn.given || group !== 'fixed_admin') {
      await db.run('UPDATE employees SET full_day_start=$1, full_day_end=$2 WHERE id=$3',
        [group === 'fixed_admin' ? fdIn.start ?? null : null, group === 'fixed_admin' ? fdIn.end ?? null : null, id]);
    }
    await db.run(
      `UPDATE employees SET name=$1, worker_group=$2, daily_rate=$3, monthly_salary=$4, petrol_monthly=$5,
         bank_ac_no=$6, ifsc_code=$7, ac_holder_name=$8, joined_on=$9, notes=$10, active=$11 WHERE id=$12`,
      [(name ?? emp.name).trim(), group,
       group === 'labour' ? (daily_rate != null ? Number(daily_rate) : emp.daily_rate) : null,
       FIXED_GROUPS.includes(group) ? (monthly_salary != null ? Number(monthly_salary) : emp.monthly_salary) : null,
       PETROL_GROUPS.includes(group) ? (petrol_monthly != null ? Number(petrol_monthly) : emp.petrol_monthly) : 0,
       bank_ac_no !== undefined ? ((bank_ac_no || '').trim() || null) : emp.bank_ac_no,
       ifsc_code !== undefined ? ((ifsc_code || '').trim() || null) : emp.ifsc_code,
       ac_holder_name !== undefined ? ((ac_holder_name || '').trim() || null) : emp.ac_holder_name,
       joined_on !== undefined ? (joined_on || null) : emp.joined_on,
       notes !== undefined ? ((notes || '').trim() || null) : emp.notes,
       active !== undefined ? !!active : emp.active, id]);
    res.json({ message: 'Employee updated' });
  } catch (e) {
    console.error('employee update error:', e);
    res.status(500).json({ error: 'Failed to update employee' });
  }
});

// Hard-delete a worker (owner) — only when they carry NO payroll history
// (never appeared in a run, no advances, no leave ledger). Leavers should be
// deactivated instead so their salary records survive.
router.delete('/employees/:id', authenticate, authorize('owner'), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid employee id' });
    const db = getDB();
    const emp = await db.get('SELECT id, name FROM employees WHERE id=$1', [id]);
    if (!emp) return res.status(404).json({ error: 'Employee not found' });
    const hist = await db.get(`
      SELECT (SELECT COUNT(*) FROM payroll_lines WHERE employee_id=$1)
           + (SELECT COUNT(*) FROM employee_advances WHERE employee_id=$1)
           + (SELECT COUNT(*) FROM employee_leave_ledger WHERE employee_id=$1) AS n`, [id]);
    if (Number(hist.n) > 0) {
      return res.status(400).json({ error: 'This worker has payroll history — deactivate them instead of deleting' });
    }
    await db.run('DELETE FROM employees WHERE id=$1', [id]);
    await logActivity(null, null, 'employee_deleted', `Worker deleted: ${emp.name}`, req.user.id);
    res.json({ message: 'Worker deleted' });
  } catch (e) {
    console.error('employee delete error:', e);
    res.status(500).json({ error: 'Failed to delete worker' });
  }
});

// Leave ledger (owner) — balance + history, plus manual adjustment
router.get('/employees/:id/leave', authenticate, authorize('owner', 'accounts'), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid employee id' });
    const db = getDB();
    const entries = await db.all(
      `SELECT l.*, u.name AS created_by_name FROM employee_leave_ledger l
       LEFT JOIN users u ON u.id = l.created_by
       WHERE l.employee_id=$1 ORDER BY l.id DESC`, [id]);
    res.json({ balance: await leaveBalance(db, id), entries });
  } catch (e) {
    console.error('leave ledger error:', e);
    res.status(500).json({ error: 'Failed to load leave ledger' });
  }
});

router.post('/employees/:id/leave', authenticate, authorize('owner'), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid employee id' });
    const delta = Number(req.body.delta);
    if (!delta || Number.isNaN(delta)) return res.status(400).json({ error: 'Enter a non-zero adjustment' });
    const db = getDB();
    const emp = await db.get('SELECT id FROM employees WHERE id=$1', [id]);
    if (!emp) return res.status(404).json({ error: 'Employee not found' });
    await db.insert(
      `INSERT INTO employee_leave_ledger (employee_id, delta, reason, notes, created_by)
       VALUES ($1,$2,'manual',$3,$4)`,
      [id, delta, (req.body.notes || '').trim() || null, req.user.id]);
    res.status(201).json({ balance: await leaveBalance(db, id) });
  } catch (e) {
    console.error('leave adjust error:', e);
    res.status(500).json({ error: 'Failed to adjust leave' });
  }
});

// ── Advances (owner) ──────────────────────────────────────────────────────────
router.get('/employees/:id/advances', authenticate, authorize('owner', 'accounts'), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid employee id' });
    const rows = await getDB().all(
      'SELECT * FROM employee_advances WHERE employee_id=$1 ORDER BY id DESC', [id]);
    res.json(rows);
  } catch (e) {
    console.error('advances list error:', e);
    res.status(500).json({ error: 'Failed to load advances' });
  }
});

router.post('/employees/:id/advances', authenticate, authorize('owner', 'accounts'), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid employee id' });
    const amount = Number(req.body.amount);
    if (!(amount > 0)) return res.status(400).json({ error: 'Enter a valid amount' });
    if (!req.body.advance_date) return res.status(400).json({ error: 'Date is required' });
    const db = getDB();
    const emp = await db.get('SELECT id FROM employees WHERE id=$1', [id]);
    if (!emp) return res.status(404).json({ error: 'Employee not found' });
    await db.withTransaction(async (client) => {
      await client.query(
        `INSERT INTO employee_advances (employee_id, amount, advance_date, notes, created_by)
         VALUES ($1,$2,$3,$4,$5)`,
        [id, amount, req.body.advance_date, (req.body.notes || '').trim() || null, req.user.id]);
      await client.query('UPDATE employees SET advance_balance = advance_balance + $1 WHERE id=$2', [amount, id]);
    });
    res.status(201).json({ message: 'Advance recorded' });
  } catch (e) {
    console.error('advance create error:', e);
    res.status(500).json({ error: 'Failed to record advance' });
  }
});

// ── Holidays (paid festival holidays) ─────────────────────────────────────────
// Owner adds the year's paid festival holidays; accounts can view. A holiday in
// a run's month is paid for every worker (labour +1 day; fixed not deducted).
router.get('/holidays', authenticate, authorize('owner', 'accounts'), async (req, res) => {
  try {
    const year = /^\d{4}$/.test(req.query.year || '') ? req.query.year : null;
    const rows = await getDB().all(
      `SELECT h.*, u.name AS created_by_name FROM holidays h LEFT JOIN users u ON u.id = h.created_by
       ${year ? `WHERE to_char(holiday_date,'YYYY')=$1` : ''}
       ORDER BY holiday_date`, year ? [year] : []);
    res.json(rows);
  } catch (e) {
    console.error('holidays list error:', e);
    res.status(500).json({ error: 'Failed to load holidays' });
  }
});

router.post('/holidays', authenticate, authorize('owner', 'accounts'), async (req, res) => {
  try {
    const date = String(req.body.holiday_date || '').trim();
    const name = String(req.body.name || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'A valid date is required' });
    if (!name) return res.status(400).json({ error: 'Holiday name is required' });
    // NB: db.insert() appends "RETURNING id" itself — don't add another here.
    const r = await getDB().insert(
      `INSERT INTO holidays (holiday_date, name, created_by) VALUES ($1,$2,$3)
       ON CONFLICT (holiday_date) DO UPDATE SET name=EXCLUDED.name`,
      [date, name, req.user.id]);
    res.status(201).json({ id: r.lastInsertRowid });
  } catch (e) {
    console.error('holiday create error:', e);
    res.status(500).json({ error: 'Failed to add holiday' });
  }
});

router.delete('/holidays/:id', authenticate, authorize('owner', 'accounts'), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid holiday id' });
    await getDB().run('DELETE FROM holidays WHERE id=$1', [id]);
    res.json({ message: 'Holiday removed' });
  } catch (e) {
    console.error('holiday delete error:', e);
    res.status(500).json({ error: 'Failed to remove holiday' });
  }
});

// ── Payroll runs ──────────────────────────────────────────────────────────────
router.get('/runs', authenticate, authorize('owner', 'accounts'), async (req, res) => {
  try {
    const rows = await getDB().all(`
      SELECT r.*, p.name AS prepared_by_name, a.name AS approved_by_name,
        (SELECT COUNT(*) FROM payroll_lines pl WHERE pl.run_id = r.id) AS line_count,
        ${seesPay(req) ? '(SELECT COALESCE(SUM(total_payable),0) FROM payroll_lines pl WHERE pl.run_id = r.id)' : 'NULL'} AS total_payable
      FROM payroll_runs r
      LEFT JOIN users p ON p.id = r.prepared_by
      LEFT JOIN users a ON a.id = r.approved_by
      ORDER BY r.month DESC`);
    res.json(rows);
  } catch (e) {
    console.error('runs list error:', e);
    res.status(500).json({ error: 'Failed to load payroll runs' });
  }
});

// Create a month's run (accounts or owner). Seeds a line per active employee.
// The ESSL PDF is attached for record; attendance is entered/edited in the grid
// (PDF auto-parse arrives once the owner shares a sample report format).
router.post('/runs', authenticate, authorize('owner', 'accounts'), ...uploadEsslReport, async (req, res) => {
  const discardFile = () => { if (req.file?.storagePath) deleteFromStorage(req.file.storagePath).catch(() => {}); };
  try {
    const month = String(req.body.month || '').trim();
    if (!/^\d{4}-\d{2}$/.test(month)) { discardFile(); return res.status(400).json({ error: 'Month (YYYY-MM) is required' }); }
    const workingDays = parseInt(req.body.working_days, 10) || 30;
    const db = getDB();
    const dupe = await db.get('SELECT id FROM payroll_runs WHERE month=$1', [month]);
    if (dupe) { discardFile(); return res.status(409).json({ error: `A payroll run for ${month} already exists` }); }

    const employees = await db.all('SELECT * FROM employees WHERE active = TRUE ORDER BY id');
    if (!employees.length) { discardFile(); return res.status(400).json({ error: 'Add employees first' }); }
    const holidays = await paidHolidayDates(db, month);

    // Parse the ESSL PDF up front (best-effort) so the grid arrives pre-filled
    let parseResult = null;
    if (req.file?.buffer) {
      try { parseResult = await esslToAttendance(req.file.buffer, employees, workingDays, await paidHolidayDates(db, month)); }
      catch (pe) { console.error('ESSL parse (non-fatal):', pe.message); }
    }

    const runId = await db.withTransaction(async (client) => {
      const { rows } = await client.query(
        `INSERT INTO payroll_runs (month, working_days, essl_file, essl_original_name, prepared_by)
         VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [month, workingDays, req.file?.storagePath || null, req.file?.originalname || null, req.user.id]);
      for (const emp of employees) {
        // Labour never receives petrol — only fixed staff do
        const petrol = PETROL_GROUPS.includes(emp.worker_group) ? (emp.petrol_monthly || 0) : 0;
        await client.query(
          `INSERT INTO payroll_lines (run_id, employee_id, worker_group, daily_rate, monthly_salary, petrol, advance_deduction)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [rows[0].id, emp.id, emp.worker_group,
           emp.worker_group === 'labour' ? emp.daily_rate : r2(Number(emp.monthly_salary || 0) / basisDays(month, emp.worker_group)),
           FIXED_GROUPS.includes(emp.worker_group) ? emp.monthly_salary : null,
           petrol, emp.advance_balance || 0]);
      }
      if (parseResult?.updates?.length) await applyAttendanceUpdates(client, rows[0].id, parseResult.updates, holidays);
      return rows[0].id;
    });
    await logActivity(null, null, 'payroll_run_created', `Payroll run created for ${month}`, req.user.id);
    res.status(201).json({
      id: runId,
      essl: parseResult ? { applied: parseResult.applied, unmatched: parseResult.unmatched, period: parseResult.period } : null,
    });
  } catch (e) {
    console.error('run create error:', e);
    discardFile();
    // Concurrent duplicate-month create surfaces the UNIQUE(month) violation
    if (e.code === '23505') return res.status(409).json({ error: `A payroll run for this month already exists` });
    res.status(500).json({ error: 'Failed to create payroll run' });
  }
});

// Re-parse an ESSL report onto an existing draft/submitted run (owner/accounts).
// Accepts a fresh upload, else re-reads the run's stored PDF. Overwrites the
// parsed attendance fields; owner review fields (credits/petrol/advance) untouched.
router.put('/runs/:id/parse-essl', authenticate, authorize('owner', 'accounts'), ...uploadEsslReport, async (req, res) => {
  const discardFile = () => { if (req.file?.storagePath) deleteFromStorage(req.file.storagePath).catch(() => {}); };
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) { discardFile(); return res.status(400).json({ error: 'Invalid run id' }); }
    const db = getDB();
    const run = await db.get('SELECT * FROM payroll_runs WHERE id=$1', [id]);
    if (!run) { discardFile(); return res.status(404).json({ error: 'Run not found' }); }
    if (!['draft', 'submitted'].includes(run.status)) { discardFile(); return res.status(400).json({ error: 'Run is locked after approval' }); }

    let buffer = req.file?.buffer;
    if (!buffer) {
      if (!run.essl_file) return res.status(400).json({ error: 'No ESSL report on this run — attach one' });
      buffer = await downloadFromStorage(run.essl_file);
    }
    const employees = await db.all(
      'SELECT * FROM employees WHERE id IN (SELECT employee_id FROM payroll_lines WHERE run_id=$1)', [id]);
    const result = await esslToAttendance(buffer, employees, run.working_days, await paidHolidayDates(db, run.month));
    const holidays = await paidHolidayDates(db, run.month);
    await db.withTransaction(async (client) => {
      if (req.file?.storagePath) {
        const old = run.essl_file;
        await client.query('UPDATE payroll_runs SET essl_file=$1, essl_original_name=$2 WHERE id=$3',
          [req.file.storagePath, req.file.originalname, id]);
        if (old && old !== req.file.storagePath) deleteFromStorage(old).catch(() => {});
      }
      await applyAttendanceUpdates(client, id, result.updates, holidays);
      await repriceRun(client, id, holidays, run.month);
    });
    // The machine's counts are back: a remarks copy applied before can be applied again.
    try { await db.run("UPDATE payroll_remarks_sheets SET status='reset' WHERE run_id=$1 AND status='applied'", [id]); }
    catch (re) { console.error('remarks reset after ESSL re-parse:', re.message); }
    res.json({ message: 'ESSL applied', applied: result.applied, unmatched: result.unmatched, period: result.period });
  } catch (e) {
    console.error('essl parse error:', e);
    discardFile();
    res.status(500).json({ error: 'Failed to parse ESSL report' });
  }
});

router.get('/runs/:id', authenticate, authorize('owner', 'accounts'), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid run id' });
    const db = getDB();
    const run = await db.get('SELECT * FROM payroll_runs WHERE id=$1', [id]);
    if (!run) return res.status(404).json({ error: 'Run not found' });
    const full = seesPay(req);
    const lines = await db.all(`
      SELECT pl.*, e.name, e.active, e.petrol_monthly, e.advance_balance, to_char(e.joined_on, 'YYYY-MM-DD') AS joined_day,
             e.full_day_start, e.full_day_end,
             e.bank_ac_no, e.ifsc_code, e.ac_holder_name
      FROM payroll_lines pl JOIN employees e ON e.id = pl.employee_id
      WHERE pl.run_id=$1
      ORDER BY CASE pl.worker_group WHEN 'labour' THEN 0 ELSE 1 END, e.name`, [id]);

    let leaveBalances = null;
    if (full) {
      const bals = await db.all(
        `SELECT employee_id, COALESCE(SUM(delta),0) AS bal FROM employee_leave_ledger
         WHERE employee_id IN (SELECT employee_id FROM payroll_lines WHERE run_id=$1)
         GROUP BY employee_id`, [id]);
      leaveBalances = Object.fromEntries(bals.map(b => [b.employee_id, Number(b.bal)]));
    }
    res.json({
      run,
      lines: lines.map(l => visibleLine(l, full)),
      leave_balances: leaveBalances,
      paid_holidays: await paidHolidaysInMonth(db, run.month),
      policy: { month_basis_days: MONTH_BASIS_DAYS, ot_divisor: OT_DIVISOR, max_carryforward: MAX_CARRYFORWARD, max_together: MAX_TOGETHER },
    });
  } catch (e) {
    console.error('run get error:', e);
    res.status(500).json({ error: 'Failed to load run' });
  }
});

// Preserve the untouched run exactly once: the first edit (attendance or pay)
// freezes what the ESSL parse produced, so "Print Original" always shows the
// pre-change numbers.
async function freezeOriginal(db, run) {
  if (run.original_snapshot) return;
  const orig = await db.all(
    `SELECT pl.*, e.name AS employee_name, e.worker_group AS eg
       FROM payroll_lines pl JOIN employees e ON e.id = pl.employee_id
      WHERE pl.run_id=$1 ORDER BY e.name`, [run.id]);
  await db.run('UPDATE payroll_runs SET original_snapshot=$1::jsonb WHERE id=$2 AND original_snapshot IS NULL',
    [JSON.stringify(orig), run.id]);
}

// Owner's rule (30 Sep 2026): when accounts changes anything for a worker,
// the worker's Remarks box must say what was changed and why — one open
// remark per worker covering all of it. That remark is the reason logged with
// the change. An explicit change_remark (from an older page) still counts.
function changeReason(u, line) {
  const explicit = String(u.change_remark || '').trim();
  if (explicit) return explicit;
  return String((u.remarks !== undefined ? u.remarks : line.remarks) || '').trim();
}

// Attendance entry (accounts + owner) while draft/submitted:
// present/absent/OT hours/6:30-stays/remarks per line. Recomputes pay fields.
router.put('/runs/:id/attendance', authenticate, authorize('owner', 'accounts'), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid run id' });
    const db = getDB();
    const run = await db.get('SELECT * FROM payroll_runs WHERE id=$1', [id]);
    if (!run) return res.status(404).json({ error: 'Run not found' });
    if (!['draft', 'submitted'].includes(run.status)) {
      return res.status(400).json({ error: 'Attendance is locked after approval' });
    }
    const updates = Array.isArray(req.body.lines) ? req.body.lines : [];
    if (!updates.length) return res.status(400).json({ error: 'Nothing to update' });
    const holidays = await paidHolidayDates(db, run.month);
    await freezeOriginal(db, run);
    const isAccounts = req.user.role === 'accounts';
    const ATT_TRACKED = [['present_days', 'Present'], ['absent_days', 'Absent'], ['ot_hours', 'OT hours'],
      ['late_stay_days', '6:30 stays'], ['leave_credit_used', 'Leave credit'], ['left_job', 'Left (paid days worked only)'],
      ['sunday_days', 'Sundays worked']];
    const errors = [];

    await db.withTransaction(async (client) => {
      for (const u of updates) {
        const lineId = parseInt(u.id, 10);
        if (!Number.isInteger(lineId)) continue;
        const { rows } = await client.query(
          `SELECT pl.*, e.worker_group AS eg, e.daily_rate AS e_rate, e.monthly_salary AS e_salary,
                  e.petrol_monthly AS e_petrol, e.name, to_char(e.joined_on, 'YYYY-MM-DD') AS joined_day
           FROM payroll_lines pl JOIN employees e ON e.id = pl.employee_id
           WHERE pl.id=$1 AND pl.run_id=$2`, [lineId, id]);
        const line = rows[0];
        if (!line) continue;
        const newAbsent = Math.max(u.absent_days != null ? Number(u.absent_days) : Number(line.absent_days), 0);
        // Re-clamp any credit already chosen so it never exceeds the new absent
        // count — otherwise reducing absences leaves stale credit that would
        // over-debit the leave ledger at approval.
        const clampedCredit = Math.min(Number(line.leave_credit_used || 0), newAbsent);
        const merged = {
          ...line,
          present_days: u.present_days != null ? Math.max(Number(u.present_days), 0) : line.present_days,
          absent_days: newAbsent,
          ot_hours: u.ot_hours != null ? Math.max(Number(u.ot_hours), 0) : line.ot_hours,
          late_stay_days: u.late_stay_days != null ? Math.max(parseInt(u.late_stay_days, 10) || 0, 0) : line.late_stay_days,
          leave_credit_used: clampedCredit,
          left_job: u.left_job !== undefined ? (u.left_job === true || u.left_job === 'true') : !!line.left_job,
          sunday_days: FIXED_GROUPS.includes(line.worker_group) && u.sunday_days != null
            ? Math.max(Number(u.sunday_days) || 0, 0) : Number(line.sunday_days || 0),
          // late_cut_minutes flows from the row (auto-computed at parse time)
        };
        const finalRemark = u.remarks !== undefined ? ((u.remarks || '').trim() || null) : line.remarks;
        const diffs = ATT_TRACKED
          .map(([f, label]) => ({ label, from: line[f], to: merged[f] }))
          .filter(d => Number(d.from ?? 0) !== Number(d.to ?? 0));
        const remarkChanged = String(line.remarks ?? '') !== String(finalRemark ?? '');
        const reason = changeReason(u, line);
        if (diffs.length && isAccounts && !reason) {
          errors.push(`${line.name}: write in the Remarks box what was changed and why`);
          continue; // nothing applied to this worker without a remark
        }
        const emp = { worker_group: line.worker_group, daily_rate: line.eg === 'labour' ? line.e_rate : null,
                      monthly_salary: line.e_salary, petrol_monthly: line.e_petrol };
        const pay = computeLine(emp, merged, holidays, run.month);
        await client.query(
          `UPDATE payroll_lines SET present_days=$1, absent_days=$2, ot_hours=$3, late_stay_days=$4,
             leave_credit_used=$5, remarks=$6, long_leave_flag=$7, late_deduction=$8,
             base_pay=$9, ot_amount=$10, absent_deduction=$11, holiday_pay=$12, total_payable=$13, left_job=$15,
             sunday_days=$16
           WHERE id=$14`,
          [merged.present_days, merged.absent_days, merged.ot_hours, merged.late_stay_days, clampedCredit,
           u.remarks !== undefined ? ((u.remarks || '').trim() || null) : line.remarks,
           LEAVE_GROUPS.includes(line.worker_group) && Number(merged.absent_days) > MAX_TOGETHER,
           pay.late_deduction,
           pay.base_pay, pay.ot_amount, pay.absent_deduction, pay.holiday_pay, pay.total_payable, lineId, merged.left_job,
           merged.sunday_days]);
        if (diffs.length || remarkChanged) {
          const logged = diffs.map(d => ({ field: d.label, from: d.from, to: d.to }));
          if (remarkChanged) logged.push({ field: 'Remarks', from: line.remarks, to: finalRemark });
          await client.query(
            `INSERT INTO payroll_change_log (run_id, line_id, employee_name, changes, remark, changed_by)
             VALUES ($1,$2,$3,$4::jsonb,$5,$6)`,
            [id, lineId, line.name, JSON.stringify(logged), reason || null, req.user.id]);
        }
      }
      await repriceRun(client, id, holidays, run.month);
    });
    res.json({ message: 'Attendance saved', warnings: errors });
  } catch (e) {
    console.error('attendance save error:', e);
    res.status(500).json({ error: 'Failed to save attendance' });
  }
});

// Accounts submits the prepared attendance to the owner
router.put('/runs/:id/submit', authenticate, authorize('owner', 'accounts'), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid run id' });
    const db = getDB();
    const run = await db.get('SELECT * FROM payroll_runs WHERE id=$1', [id]);
    if (!run) return res.status(404).json({ error: 'Run not found' });
    if (run.status !== 'draft') return res.status(400).json({ error: 'Run is not in draft' });
    await db.run("UPDATE payroll_runs SET status='submitted', submitted_at=NOW() WHERE id=$1", [id]);
    await logActivity(null, null, 'payroll_submitted', `Payroll ${run.month} attendance submitted for owner review`, req.user.id);
    res.json({ message: 'Submitted for owner review' });
  } catch (e) {
    console.error('run submit error:', e);
    res.status(500).json({ error: 'Failed to submit run' });
  }
});

// Owner review: decide leave credits used, sick credits earned, petrol and
// advance deduction per line. Server clamps credits to balance and absences.
router.put('/runs/:id/review', authenticate, authorize('owner', 'accounts'), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid run id' });
    const db = getDB();
    const run = await db.get('SELECT * FROM payroll_runs WHERE id=$1', [id]);
    if (!run) return res.status(404).json({ error: 'Run not found' });
    if (!['draft', 'submitted'].includes(run.status)) {
      return res.status(400).json({ error: 'Run is locked after approval' });
    }
    const updates = Array.isArray(req.body.lines) ? req.body.lines : [];
    if (!updates.length) return res.status(400).json({ error: 'Nothing to update' });
    const holidays = await paidHolidayDates(db, run.month);

    await freezeOriginal(db, run);

    // Accounts edits must say why — the worker's Remarks box must have text for
    // any worker whose pay fields change, and every change lands in the log the
    // owner reviews before approving.
    const isAccounts = req.user.role === 'accounts';
    const TRACKED = [['leave_credit_used','Leave credit'], ['sick_credit_earned','Sick credit'],
      ['petrol','Petrol'], ['advance_deduction','Advance deduction'], ['remarks','Line remark']];
    const errors = [];
    await db.withTransaction(async (client) => {
      for (const u of updates) {
        const lineId = parseInt(u.id, 10);
        if (!Number.isInteger(lineId)) continue;
        const { rows } = await client.query(
          `SELECT pl.*, e.worker_group AS eg, e.daily_rate AS e_rate, e.monthly_salary AS e_salary,
                  e.petrol_monthly AS e_petrol, e.advance_balance, e.name, to_char(e.joined_on, 'YYYY-MM-DD') AS joined_day
           FROM payroll_lines pl JOIN employees e ON e.id = pl.employee_id
           WHERE pl.id=$1 AND pl.run_id=$2`, [lineId, id]);
        const line = rows[0];
        if (!line) continue;

        // Credits can only cover absences (holidays are never counted as absent)
        const deductibleAbsent = Math.max(Number(line.absent_days), 0);
        let creditUsed = u.leave_credit_used != null ? Number(u.leave_credit_used) : Number(line.leave_credit_used);
        if (LEAVE_GROUPS.includes(line.worker_group)) {
          const { rows: balRows } = await client.query(
            'SELECT COALESCE(SUM(delta),0) AS bal FROM employee_leave_ledger WHERE employee_id=$1', [line.employee_id]);
          const bal = Number(balRows[0].bal);
          // This month's leave can be used this month (owner, 2 Oct 2026):
          // carried-in balance + this month's accrual + this month's 6:30 credits
          const sickNow = line.worker_group === 'fixed_admin'
            ? Math.max(u.sick_credit_earned != null ? Number(u.sick_credit_earned) : Number(line.sick_credit_earned), 0) : 0;
          const usable = bal + (MONTHLY_ACCRUAL[line.worker_group] || 0) + sickNow;
          if (creditUsed > usable) { errors.push(`${line.name}: only ${usable} leave credit available`); creditUsed = usable; }
          if (creditUsed > deductibleAbsent) creditUsed = deductibleAbsent;
          // No more than 7 paid leaves may be taken together — excess is unpaid
          if (creditUsed > MAX_TOGETHER) { errors.push(`${line.name}: paid leave capped at ${MAX_TOGETHER} (max together)`); creditUsed = MAX_TOGETHER; }
          if (creditUsed < 0) creditUsed = 0;
        } else {
          creditUsed = 0; // labour and no-leave production get no paid leave
        }

        let advance = u.advance_deduction != null ? Number(u.advance_deduction) : Number(line.advance_deduction);
        if (advance < 0) advance = 0;
        if (advance > Number(line.advance_balance)) {
          errors.push(`${line.name}: advance deduction capped at balance ₹${line.advance_balance}`);
          advance = Number(line.advance_balance);
        }

        const sickEarned = line.worker_group === 'fixed_admin'
          ? Math.max(u.sick_credit_earned != null ? Number(u.sick_credit_earned) : Number(line.sick_credit_earned), 0)
          : 0;

        const finalVals = { leave_credit_used: creditUsed, advance_deduction: advance,
          sick_credit_earned: line.worker_group === 'fixed_admin'
            ? Math.max(u.sick_credit_earned != null ? Number(u.sick_credit_earned) : Number(line.sick_credit_earned), 0) : 0,
          petrol: u.petrol != null ? Number(u.petrol) : Number(line.petrol),
          remarks: u.remarks !== undefined ? ((u.remarks || '').trim() || null) : line.remarks };
        const diffs = TRACKED
          .map(([f, label]) => ({ f, label, from: line[f], to: finalVals[f] }))
          .filter(d => String(d.from ?? '') !== String(d.to ?? ''));
        const reason = changeReason(u, line);
        if (diffs.some(d => d.f !== 'remarks') && isAccounts && !reason) {
          errors.push(`${line.name}: write in the Remarks box what was changed and why`);
          continue; // skip this line entirely; nothing applied without a reason
        }

        const merged = { ...line, leave_credit_used: creditUsed, advance_deduction: advance,
          petrol: u.petrol != null ? Number(u.petrol) : Number(line.petrol) };
        const emp = { worker_group: line.worker_group, daily_rate: line.eg === 'labour' ? line.e_rate : null,
                      monthly_salary: line.e_salary, petrol_monthly: merged.petrol };
        const pay = computeLine(emp, merged, holidays, run.month);
        await client.query(
          `UPDATE payroll_lines SET leave_credit_used=$1, sick_credit_earned=$2, petrol=$3, advance_deduction=$4,
             remarks=$5, base_pay=$6, ot_amount=$7, absent_deduction=$8, holiday_pay=$9, late_deduction=$10, total_payable=$11
           WHERE id=$12`,
          [creditUsed, sickEarned, pay.petrol, advance,
           u.remarks !== undefined ? ((u.remarks || '').trim() || null) : line.remarks,
           pay.base_pay, pay.ot_amount, pay.absent_deduction, pay.holiday_pay, pay.late_deduction, pay.total_payable, lineId]);
        if (diffs.length) {
          await client.query(
            `INSERT INTO payroll_change_log (run_id, line_id, employee_name, changes, remark, changed_by)
             VALUES ($1,$2,$3,$4::jsonb,$5,$6)`,
            [id, lineId, line.name,
             JSON.stringify(diffs.map(d => ({ field: d.label, from: d.from, to: d.to }))),
             reason || null, req.user.id]);
        }
      }
      await repriceRun(client, id, holidays, run.month);
    });
    res.json({ message: 'Review saved', warnings: errors });
  } catch (e) {
    console.error('run review error:', e);
    res.status(500).json({ error: 'Failed to save review' });
  }
});

// The frozen pre-change snapshot (for Print Original) and the change log.
router.get('/runs/:id/original', authenticate, authorize('owner', 'accounts'), async (req, res) => {
  const db = getDB();
  const run = await db.get('SELECT id, month, original_snapshot FROM payroll_runs WHERE id=$1', [req.params.id]);
  if (!run) return res.status(404).json({ error: 'Run not found' });
  res.json({ month: run.month, lines: run.original_snapshot || null });
});
router.get('/runs/:id/changes', authenticate, authorize('owner', 'accounts'), async (req, res) => {
  const db = getDB();
  const rows = await db.all(
    `SELECT cl.*, u.name AS changed_by_name FROM payroll_change_log cl
     LEFT JOIN users u ON u.id = cl.changed_by
     WHERE cl.run_id=$1 ORDER BY cl.id DESC`, [req.params.id]);
  res.json(rows);
});

// Owner approves: locks the month, posts the leave ledger (+1 monthly accrual
// for fixed groups, +sick credits, −credits used), settles advances, trims
// year-start carryforward to the 5-leave cap.
router.put('/runs/:id/approve', authenticate, authorize('owner'), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid run id' });
    const db = getDB();
    const pre = await db.get('SELECT id, status, month FROM payroll_runs WHERE id=$1', [id]);
    if (!pre) return res.status(404).json({ error: 'Run not found' });
    if (!['draft', 'submitted'].includes(pre.status)) {
      return res.status(400).json({ error: 'Run is already approved' });
    }

    let total = 0, lineCount = 0;
    const outcome = await db.withTransaction(async (client) => {
      // Lock the run row and re-check status inside the txn so two concurrent
      // approvals can't both post the ledger / settle advances.
      const { rows: runRows } = await client.query('SELECT * FROM payroll_runs WHERE id=$1 FOR UPDATE', [id]);
      const run = runRows[0];
      if (!run || !['draft', 'submitted'].includes(run.status)) return { already: true };
      const isJanuary = run.month.endsWith('-01');
      const holidays = (await client.query(
        `SELECT to_char(holiday_date,'YYYY-MM-DD') AS d FROM holidays WHERE paid=TRUE AND to_char(holiday_date,'YYYY-MM')=$1`, [run.month])).rows.map(r => r.d);
      const lines = (await client.query(
        `SELECT pl.*, e.name, e.daily_rate AS e_rate, e.monthly_salary AS e_salary, e.petrol_monthly AS e_petrol,
                e.advance_balance, to_char(e.joined_on, 'YYYY-MM-DD') AS joined_day
         FROM payroll_lines pl JOIN employees e ON e.id = pl.employee_id WHERE pl.run_id=$1`, [id])).rows;

      for (const line of lines) {
        const emp = { worker_group: line.worker_group, daily_rate: line.worker_group === 'labour' ? line.e_rate : null,
                      monthly_salary: line.e_salary, petrol_monthly: line.petrol };
        let creditUsed = Number(line.leave_credit_used || 0);

        if (LEAVE_GROUPS.includes(line.worker_group)) {
          // Year start: trim carryforward above the cap BEFORE this month's postings
          if (isJanuary) {
            const { rows: b } = await client.query(
              'SELECT COALESCE(SUM(delta),0) AS bal FROM employee_leave_ledger WHERE employee_id=$1', [line.employee_id]);
            const bal = Number(b[0].bal);
            if (bal > MAX_CARRYFORWARD) {
              await client.query(
                `INSERT INTO employee_leave_ledger (employee_id, delta, reason, payroll_run_id, notes, created_by)
                 VALUES ($1,$2,'year_trim',$3,$4,$5)`,
                [line.employee_id, MAX_CARRYFORWARD - bal, id,
                 `Carryforward trimmed to ${MAX_CARRYFORWARD} at year start`, req.user.id]);
            }
          }
          // Re-clamp credit against the LIVE (post-trim) balance, absences and the
          // max-together cap, then re-price the line if it changed — the review
          // clamp may be stale (attendance edited, or the January trim just ran).
          const { rows: b2 } = await client.query(
            'SELECT COALESCE(SUM(delta),0) AS bal FROM employee_leave_ledger WHERE employee_id=$1', [line.employee_id]);
          const liveBal = Number(b2[0].bal);
          // This month's accrual and 6:30 credits can be used this month too
          // (owner, 2 Oct 2026) — they post below, after the usage.
          const usable = liveBal + (MONTHLY_ACCRUAL[line.worker_group] || 0)
            + (line.worker_group === 'fixed_admin' ? Math.max(Number(line.sick_credit_earned) || 0, 0) : 0);
          // Credits cover only absences (holidays are never counted as absent)
          const deductibleAbsent = Math.max(Number(line.absent_days), 0);
          creditUsed = Math.max(0, Math.min(creditUsed, usable, deductibleAbsent, MAX_TOGETHER));
        } else {
          creditUsed = 0;
        }

        // Re-cap the advance deduction against the LIVE balance (a prior month's
        // run may have settled part of it since this line was seeded/reviewed).
        const liveAdvBal = Number(line.advance_balance || 0);
        const deduction = Math.max(0, Math.min(Number(line.advance_deduction || 0), liveAdvBal));

        // Recompute pay with the final clamped values and freeze it on the line
        const pay = computeLine(emp, { ...line, leave_credit_used: creditUsed, advance_deduction: deduction, petrol: line.petrol }, holidays, run.month);
        await client.query(
          `UPDATE payroll_lines SET leave_credit_used=$1, advance_deduction=$2,
             base_pay=$3, ot_amount=$4, absent_deduction=$5, holiday_pay=$6, late_deduction=$7, total_payable=$8,
             early_leave_deduction=$10, sunday_pay=$11 WHERE id=$9`,
          [creditUsed, deduction, pay.base_pay, pay.ot_amount, pay.absent_deduction, pay.holiday_pay, pay.late_deduction, pay.total_payable, line.id,
           pay.early_leave_deduction || 0, pay.sunday_pay || 0]);
        total += Number(pay.total_payable);
        lineCount += 1;

        if (LEAVE_GROUPS.includes(line.worker_group)) {
          if (creditUsed > 0) {
            await client.query(
              `INSERT INTO employee_leave_ledger (employee_id, delta, reason, payroll_run_id, notes, created_by)
               VALUES ($1,$2,'used',$3,$4,$5)`,
              [line.employee_id, -creditUsed, id, `Used in ${run.month}`, req.user.id]);
          }
          const accrual = MONTHLY_ACCRUAL[line.worker_group] || 0;
          if (accrual > 0) {
            await client.query(
              `INSERT INTO employee_leave_ledger (employee_id, delta, reason, payroll_run_id, notes, created_by)
               VALUES ($1,$2,'monthly_accrual',$3,$4,$5)`,
              [line.employee_id, accrual, id, `Monthly paid leave (${accrual}) for ${run.month}`, req.user.id]);
          }
          if (line.worker_group === 'fixed_admin' && Number(line.sick_credit_earned) > 0) {
            await client.query(
              `INSERT INTO employee_leave_ledger (employee_id, delta, reason, payroll_run_id, notes, created_by)
               VALUES ($1,$2,'sick_630',$3,$4,$5)`,
              [line.employee_id, Number(line.sick_credit_earned), id,
               `6:30 late-stay sick credit for ${run.month}`, req.user.id]);
          }
        }

        // Settle advances oldest-first, up to the deducted amount only
        if (deduction > 0) {
          await client.query('UPDATE employees SET advance_balance = GREATEST(advance_balance - $1, 0) WHERE id=$2',
            [deduction, line.employee_id]);
          let remaining = deduction;
          const { rows: adv } = await client.query(
            'SELECT id, amount FROM employee_advances WHERE employee_id=$1 AND settled=FALSE ORDER BY advance_date, id', [line.employee_id]);
          for (const a of adv) {
            if (remaining <= 0.0001) break;
            if (Number(a.amount) <= remaining + 0.0001) {
              await client.query('UPDATE employee_advances SET settled=TRUE, payroll_run_id=$1 WHERE id=$2', [id, a.id]);
              remaining = r2(remaining - Number(a.amount));
            }
            // partial coverage of an advance leaves it unsettled (balance still tracks the remainder)
          }
        }

        // Post the net salary into the Account Statement as an Unpaid Bank entry,
        // linked to this line so marking it paid there flips the line to paid.
        // The PAYMENT is rounded to the nearest rupee (banks/cash don't deal in
        // paise); the payroll line keeps its exact computed figure.
        const payAmount = Math.round(Number(pay.total_payable));
        if (payAmount > 0) {
          await client.query(
            `INSERT INTO petty_cash_entries
               (entry_date, entry_type, category, description, paid_to, amount,
                payment_method, affects_cash, payroll_line_id, created_by)
             VALUES (CURRENT_DATE, 'expense', 'Salary', $1, $2, $3, 'unpaid_bank', FALSE, $4, $5)`,
            [`Salary ${run.month}`, line.name, payAmount, line.id, req.user.id]);
        }
      }
      await client.query(
        `UPDATE payroll_runs SET status='approved', approved_by=$1, approved_at=NOW() WHERE id=$2`,
        [req.user.id, id]);
      return { already: false };
    });
    if (outcome.already) return res.status(400).json({ error: 'Run is already approved' });
    await logActivity(null, null, 'payroll_approved',
      `Payroll ${pre.month} approved — ${lineCount} workers, ₹${r2(total)}`, req.user.id);
    res.json({ message: 'Payroll approved' });
  } catch (e) {
    console.error('run approve error:', e);
    res.status(500).json({ error: 'Failed to approve run' });
  }
});

// Add a worker to an existing draft/submitted run (owner) — for someone hired
// or reactivated after the run was created. Seeds one line; UNIQUE(run_id,
// employee_id) guards against duplicates.
router.post('/runs/:id/add-employee', authenticate, authorize('owner', 'accounts'), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const empId = parseInt(req.body.employee_id, 10);
    if (!Number.isInteger(id) || !Number.isInteger(empId)) return res.status(400).json({ error: 'Invalid id' });
    const db = getDB();
    const run = await db.get('SELECT * FROM payroll_runs WHERE id=$1', [id]);
    if (!run) return res.status(404).json({ error: 'Run not found' });
    if (!['draft', 'submitted'].includes(run.status)) return res.status(400).json({ error: 'Run is locked after approval' });
    const emp = await db.get('SELECT * FROM employees WHERE id=$1', [empId]);
    if (!emp) return res.status(404).json({ error: 'Employee not found' });
    const dupe = await db.get('SELECT id FROM payroll_lines WHERE run_id=$1 AND employee_id=$2', [id, empId]);
    if (dupe) return res.status(409).json({ error: 'Worker already in this run' });
    const petrol = PETROL_GROUPS.includes(emp.worker_group) ? (emp.petrol_monthly || 0) : 0;
    await db.run(
      `INSERT INTO payroll_lines (run_id, employee_id, worker_group, daily_rate, monthly_salary, petrol, advance_deduction)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, empId, emp.worker_group,
       emp.worker_group === 'labour' ? emp.daily_rate : r2(Number(emp.monthly_salary || 0) / basisDays(run.month, emp.worker_group)),
       FIXED_GROUPS.includes(emp.worker_group) ? emp.monthly_salary : null, petrol, emp.advance_balance || 0]);
    // Fill the new line from the run's own attendance report, if it has one.
    let filled = null;
    if (run.essl_file) {
      try {
        const buffer = await downloadFromStorage(run.essl_file);
        const result = await esslToAttendance(buffer, [emp], run.working_days, await paidHolidayDates(db, run.month));
        const holidays = await paidHolidayDates(db, run.month);
        await db.withTransaction(async (client) => {
          await applyAttendanceUpdates(client, id, result.updates, holidays);
          await repriceRun(client, id, holidays, run.month);
        });
        filled = result.updates[0] || null;
      } catch (pe) { console.error('add-employee attendance (non-fatal):', pe.message); }
    }
    res.status(201).json({ message: filled ? `Worker added — ${filled.present_days} day(s) present from the report` : 'Worker added to run' });
  } catch (e) {
    console.error('add-employee error:', e);
    res.status(500).json({ error: 'Failed to add worker to run' });
  }
});

// Workers the attendance report shows at work who are NOT in this run (owner,
// 1 Dec 2026: Mukesh was inactive when November was made and was left out
// silently). Active or not — the page names them and can add them.
router.get('/runs/:id/missing-workers', authenticate, authorize('owner', 'accounts'), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid run id' });
    const db = getDB();
    const run = await db.get('SELECT * FROM payroll_runs WHERE id=$1', [id]);
    if (!run) return res.status(404).json({ error: 'Run not found' });
    if (!run.essl_file || !['draft', 'submitted'].includes(run.status)) return res.json({ missing: [] });
    const buffer = await downloadFromStorage(run.essl_file);
    const parsed = await parseEssl(buffer, { holidayDates: await paidHolidayDates(db, run.month) });
    const employees = await db.all('SELECT * FROM employees ORDER BY id');
    const inRun = new Set((await db.all('SELECT employee_id FROM payroll_lines WHERE run_id=$1', [id])).map(r => r.employee_id));
    const { matched } = matchEmployees(parsed.workers, employees);
    const missing = [];
    for (const e of employees) {
      const a = matched.get(e.id);
      if (!inRun.has(e.id) && a && a.present > 0) missing.push({ employee_id: e.id, name: e.name, active: e.active, present_days: a.present });
    }
    res.json({ missing });
  } catch (e) {
    console.error('missing-workers error:', e);
    res.status(500).json({ error: 'Failed to check the report for missing workers' });
  }
});

// Delete a draft/submitted run (owner) — before approval, e.g. to recreate it
// with a corrected ESSL or roster. Lines cascade. Approved/paid runs are kept.
router.delete('/runs/:id', authenticate, authorize('owner'), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid run id' });
    const db = getDB();
    const run = await db.get('SELECT * FROM payroll_runs WHERE id=$1', [id]);
    if (!run) return res.status(404).json({ error: 'Run not found' });
    if (!['draft', 'submitted'].includes(run.status)) {
      return res.status(400).json({ error: 'Approved payroll cannot be deleted' });
    }
    await db.run('DELETE FROM payroll_runs WHERE id=$1', [id]);
    if (run.essl_file) deleteFromStorage(run.essl_file).catch(() => {});
    await logActivity(null, null, 'payroll_run_deleted', `Draft payroll run ${run.month} deleted`, req.user.id);
    res.json({ message: 'Run deleted' });
  } catch (e) {
    console.error('run delete error:', e);
    res.status(500).json({ error: 'Failed to delete run' });
  }
});

// Owner marks the whole month paid (salary day = 7th) or individual lines
router.put('/runs/:id/mark-paid', authenticate, authorize('owner'), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid run id' });
    const db = getDB();
    const run = await db.get('SELECT * FROM payroll_runs WHERE id=$1', [id]);
    if (!run) return res.status(404).json({ error: 'Run not found' });
    if (run.status === 'draft' || run.status === 'submitted') {
      return res.status(400).json({ error: 'Approve the run first' });
    }
    // Mark lines paid + flip the linked Account-Statement salary entries to Paid
    // Bank, and settle the run — all in one transaction so they never desync.
    // Salaries always go out of the primary bank account (Kotak), so the
    // entries are tagged with it here — otherwise a bulk mark-paid would leave
    // every salary untagged and neither account would reconcile.
    const primaryBank = await db.get('SELECT id, name FROM bank_accounts WHERE active AND is_primary ORDER BY id LIMIT 1');
    const bankId = primaryBank?.id || null;
    // The salary entries that move off Unpaid Bank, kept so accounts can be told.
    let cleared = [];
    const remainingN = await db.withTransaction(async (client) => {
      if (Array.isArray(req.body.line_ids) && req.body.line_ids.length) {
        const ids = req.body.line_ids.map(n => parseInt(n, 10)).filter(Number.isInteger);
        await client.query(`UPDATE payroll_lines SET paid=TRUE WHERE run_id=$1 AND id = ANY($2)`, [id, ids]);
        ({ rows: cleared } = await client.query(`UPDATE petty_cash_entries SET payment_method='paid_bank', affects_cash=TRUE,
                             bank_account_id=COALESCE(bank_account_id, $2)
                      WHERE payment_method='unpaid_bank' AND payroll_line_id = ANY($1)
                      RETURNING amount, paid_to`, [ids, bankId]));
      } else {
        await client.query('UPDATE payroll_lines SET paid=TRUE WHERE run_id=$1', [id]);
        ({ rows: cleared } = await client.query(`UPDATE petty_cash_entries SET payment_method='paid_bank', affects_cash=TRUE,
                             bank_account_id=COALESCE(bank_account_id, $2)
                      WHERE payment_method='unpaid_bank' AND payroll_line_id IN (SELECT id FROM payroll_lines WHERE run_id=$1)
                      RETURNING amount, paid_to`, [id, bankId]));
      }
      const { rows } = await client.query(
        'SELECT COUNT(*)::int AS n FROM payroll_lines WHERE run_id=$1 AND paid=FALSE', [id]);
      if (rows[0].n === 0 && run.status !== 'paid') {
        await client.query("UPDATE payroll_runs SET status='paid', paid_at=NOW() WHERE id=$1", [id]);
      }
      return rows[0].n;
    });
    if (remainingN === 0 && run.status !== 'paid') {
      await logActivity(null, null, 'payroll_paid', `Payroll ${run.month} fully paid`, req.user.id);
    }
    // Accounts hears when the owner clears Unpaid Bank salary entries — one
    // notification per action, so paying a whole month is one message, not one
    // per worker (owner, 30 Sep 2026). Never undoes the payment if it fails.
    if (cleared.length) {
      try {
        const total = cleared.reduce((t, r) => t + Number(r.amount || 0), 0);
        const inr = (n) => `₹${Number(n || 0).toLocaleString('en-IN')}`;
        const from = primaryBank?.name ? ` · paid from ${primaryBank.name}` : '';
        await notifyRole(db, 'accounts', cleared.length === 1
          ? { type: 'unpaid_bank_cleared', title: `Unpaid bank cleared: ${inr(total)}`,
              body: `Salary · ${cleared[0].paid_to || 'worker'} · payroll ${run.month}${from}`,
              link: '/petty-cash', sourceUserId: req.user.id }
          : { type: 'unpaid_bank_cleared', title: `Unpaid bank cleared: ${inr(total)} in salaries`,
              body: `${cleared.length} salary entries for payroll ${run.month}${from}`,
              link: '/petty-cash', sourceUserId: req.user.id });
      } catch (err) { console.error('salary cleared notify failed:', err.message); }
    }
    res.json({ message: 'Marked paid', all_paid: remainingN === 0 });
  } catch (e) {
    console.error('mark paid error:', e);
    res.status(500).json({ error: 'Failed to mark paid' });
  }
});

// ── Attendance remarks copy (owner, 2 Jan 2027) ──────────────────────────────
// "after the original is added, add another upload with the remarks so that
// you can read and make the changes accordingly". The payroll is made from the
// machine's ESSL report; accounts types the reasons into its Remarks column
// (in Word) and uploads that copy here. Claude reads the remarks
// (lib/attendanceRemarks.js), each remarked day becomes a present/absent change
// to tick, and the ticked ones are applied with the reason written into the
// worker's Remarks box and the change log.
async function remarksReview(db, run, sheet) {
  const read = sheet?.read_json;
  if (!read) return null;
  if (!read.readable) return { readable: false, notes: read.notes || 'The remarks copy could not be read.' };
  const lines = await db.all(
    `SELECT pl.id, pl.employee_id, pl.worker_group, pl.present_days, pl.absent_days, pl.early_leave_minutes, pl.sunday_days,
            e.name, e.full_day_start, e.full_day_end
       FROM payroll_lines pl JOIN employees e ON e.id = pl.employee_id WHERE pl.run_id=$1`, [run.id]);
  const applied = await db.all(
    "SELECT applied_changes FROM payroll_remarks_sheets WHERE run_id=$1 AND status='applied' AND id <> $2", [run.id, sheet.id]);
  const appliedKeys = new Set(applied.flatMap(a => (a.applied_changes || []).map(d => d.key)));
  const p = proposeFromRemarks({ read, lines, holidays: await paidHolidayDates(db, run.month), month: run.month, appliedKeys });
  return { readable: true, period_from: read.period_from || null, period_to: read.period_to || null, notes: read.notes || '', ...p };
}
const sheetOut = (s) => s && ({ id: s.id, file_path: s.file_path, file_name: s.file_name, status: s.status,
  created_at: s.created_at, applied_at: s.applied_at, applied_changes: s.applied_changes || null });

router.get('/runs/:id/remarks', authenticate, authorize('owner', 'accounts'), async (req, res) => {
  try {
    const db = getDB();
    const run = await db.get('SELECT * FROM payroll_runs WHERE id=$1', [parseInt(req.params.id, 10) || 0]);
    if (!run) return res.status(404).json({ error: 'Run not found' });
    const sheet = await db.get("SELECT * FROM payroll_remarks_sheets WHERE run_id=$1 AND status <> 'replaced' ORDER BY id DESC LIMIT 1", [run.id]);
    res.json({ sheet: sheetOut(sheet), review: sheet && sheet.status === 'read' ? await remarksReview(db, run, sheet) : null });
  } catch (e) {
    if (e.code === '42P01') return res.json({ sheet: null, review: null });
    console.error('remarks get error:', e);
    res.status(500).json({ error: 'Failed to load the remarks copy' });
  }
});

router.post('/runs/:id/remarks', authenticate, authorize('owner', 'accounts'), ...uploadPayrollRemarks, async (req, res) => {
  const discardFile = () => { if (req.file?.storagePath) deleteFromStorage(req.file.storagePath).catch(() => {}); };
  try {
    const db = getDB();
    const run = await db.get('SELECT * FROM payroll_runs WHERE id=$1', [parseInt(req.params.id, 10) || 0]);
    if (!run) { discardFile(); return res.status(404).json({ error: 'Run not found' }); }
    if (!['draft', 'submitted'].includes(run.status)) { discardFile(); return res.status(400).json({ error: 'Attendance is locked after approval' }); }
    if (!req.file?.buffer) return res.status(400).json({ error: 'Attach the attendance report with the remarks (PDF)' });
    let read;
    try { read = await readRemarks({ buffer: req.file.buffer, mimetype: req.file.mimetype, month: run.month }); }
    catch (re) { console.error('remarks read failed:', re.message); read = { readable: false, notes: 'The remarks copy could not be read just now — try again in a minute.' }; }
    const sheet = await db.withTransaction(async (client) => {
      await client.query("UPDATE payroll_remarks_sheets SET status='replaced' WHERE run_id=$1 AND status='read'", [run.id]);
      const { rows } = await client.query(
        `INSERT INTO payroll_remarks_sheets (run_id, file_path, file_name, read_json, status, created_by)
         VALUES ($1,$2,$3,$4::jsonb,'read',$5) RETURNING *`,
        [run.id, req.file.storagePath || null, req.file.originalname || null, JSON.stringify(read), req.user.id]);
      return rows[0];
    });
    await logActivity(null, null, 'payroll_remarks_read', `Payroll ${run.month}: attendance remarks copy read (${req.file.originalname})`, req.user.id);
    res.status(201).json({ sheet: sheetOut(sheet), review: await remarksReview(db, run, sheet) });
  } catch (e) {
    console.error('remarks upload error:', e);
    discardFile();
    if (e.code === '42P01') return res.status(503).json({ error: 'The app is finishing an update — try again in a few minutes.' });
    res.status(500).json({ error: 'Failed to read the remarks copy' });
  }
});

// Apply the ticked days (keys `${date}|${employee_id}`). The proposal is worked
// out again from the lines as they stand now, so a stale page can't double up.
router.post('/runs/:id/remarks/:sid/apply', authenticate, authorize('owner', 'accounts'), async (req, res) => {
  try {
    const db = getDB();
    const run = await db.get('SELECT * FROM payroll_runs WHERE id=$1', [parseInt(req.params.id, 10) || 0]);
    if (!run) return res.status(404).json({ error: 'Run not found' });
    if (!['draft', 'submitted'].includes(run.status)) return res.status(400).json({ error: 'Attendance is locked after approval' });
    const sheet = await db.get('SELECT * FROM payroll_remarks_sheets WHERE id=$1 AND run_id=$2', [parseInt(req.params.sid, 10) || 0, run.id]);
    if (!sheet) return res.status(404).json({ error: 'Remarks copy not found' });
    if (sheet.status !== 'read') return res.status(400).json({ error: sheet.status === 'applied' ? 'These remarks are already applied' : 'A newer remarks copy has been uploaded' });
    const keys = new Set((Array.isArray(req.body.keys) ? req.body.keys : []).map(String));
    const review = await remarksReview(db, run, sheet);
    if (!review?.readable) return res.status(400).json({ error: 'The remarks copy could not be read — upload it again' });
    const picked = review.workers.map(w => ({ ...w, days: w.days.filter(d => keys.has(d.key)) })).filter(w => w.days.length);
    const holidays = await paidHolidayDates(db, run.month);
    await freezeOriginal(db, run);
    const applied = [];
    await db.withTransaction(async (client) => {
      const lock = await client.query("SELECT status FROM payroll_remarks_sheets WHERE id=$1 FOR UPDATE", [sheet.id]);
      if (lock.rows[0]?.status !== 'read') throw Object.assign(new Error('These remarks are already applied'), { status: 400 });
      for (const w of picked) {
        const { rows } = await client.query(
          `SELECT pl.*, e.name FROM payroll_lines pl JOIN employees e ON e.id = pl.employee_id WHERE pl.id=$1 AND pl.run_id=$2 FOR UPDATE OF pl`, [w.line_id, run.id]);
        const line = rows[0];
        if (!line) continue;
        const dp = w.days.reduce((a, d) => a + d.present_change, 0), da = w.days.reduce((a, d) => a + d.absent_change, 0);
        const present = Math.max(0, Number(line.present_days || 0) + dp), absent = Math.max(0, Number(line.absent_days || 0) + da);
        const credit = Math.min(Number(line.leave_credit_used || 0), absent);
        const early = Number(line.early_leave_minutes || 0) + w.days.reduce((a, d) => a + (Number(d.early_minutes) || 0), 0);
        const sundays = Math.max(0, Number(line.sunday_days || 0) + w.days.reduce((a, d) => a + (Number(d.sunday_change) || 0), 0));
        const text = remarkText(w.days);
        const remarks = [String(line.remarks || '').trim(), text].filter(Boolean).join(' | ');
        await client.query(
          `UPDATE payroll_lines SET present_days=$1, absent_days=$2, leave_credit_used=$3, remarks=$4, long_leave_flag=$5,
             early_leave_minutes=$7, sunday_days=$8 WHERE id=$6`,
          [present, absent, credit, remarks, LEAVE_GROUPS.includes(line.worker_group) && absent > MAX_TOGETHER, line.id, early, sundays]);
        const logged = [];
        if (Number(line.present_days || 0) !== present) logged.push({ field: 'Present', from: line.present_days, to: present });
        if (Number(line.absent_days || 0) !== absent) logged.push({ field: 'Absent', from: line.absent_days, to: absent });
        if (Number(line.sunday_days || 0) !== sundays) logged.push({ field: 'Sundays worked', from: Number(line.sunday_days || 0), to: sundays });
        if (Number(line.early_leave_minutes || 0) !== early) logged.push({ field: 'Early leave (minutes)', from: Number(line.early_leave_minutes || 0), to: early });
        logged.push({ field: 'Remarks', from: line.remarks, to: remarks });
        await client.query(
          `INSERT INTO payroll_change_log (run_id, line_id, employee_name, changes, remark, changed_by)
           VALUES ($1,$2,$3,$4::jsonb,$5,$6)`, [run.id, line.id, line.name, JSON.stringify(logged), text, req.user.id]);
        applied.push(...w.days.map(d => ({ key: d.key, date: d.date, worker: d.worker, line_id: d.line_id, remark: d.remark,
          meaning: d.meaning, decision: d.decision, present_change: d.present_change, absent_change: d.absent_change,
          early_minutes: Number(d.early_minutes) || 0, sunday_change: Number(d.sunday_change) || 0 })));
      }
      await repriceRun(client, run.id, holidays, run.month);
      await client.query(
        "UPDATE payroll_remarks_sheets SET status='applied', applied_changes=$1::jsonb, applied_by=$2, applied_at=NOW() WHERE id=$3",
        [JSON.stringify(applied), req.user.id, sheet.id]);
    });
    await logActivity(null, null, 'payroll_remarks_applied',
      `Payroll ${run.month}: ${applied.length} day(s) changed from the attendance remarks copy`, req.user.id);
    res.json({ message: 'Applied', days: applied.length, workers: picked.length });
  } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message });
    console.error('remarks apply error:', e);
    res.status(500).json({ error: 'Failed to apply the remarks — nothing was changed' });
  }
});

// For scripts/test_payroll_left.cjs.
router.computeLine = computeLine;
router.repriceRun = repriceRun;
router.applyAttendanceUpdates = applyAttendanceUpdates;

module.exports = router;
