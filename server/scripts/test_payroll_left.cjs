// Payroll "Left", joining date and missing workers (owner, 1 Dec 2026) — on the LIVE November run inside one
// transaction that is ROLLED BACK; nothing is kept.
const S=__dirname+'/..';
require(S+'/node_modules/dotenv').config({path:S+'/.env'});
const dbm=require(S+'/src/db');
let failed=0; const ok=(n,c,i='')=>{console.log(`${c?'PASS':'FAIL'}  ${n}${c?'':'  — '+i}`); if(!c) failed++;};
(async()=>{
  const router=require(S+'/src/routes/payroll.js'); const cl=router.computeLine;
  // Pure
  const sal={worker_group:'fixed_production_nl',monthly_salary:18000};
  const left=cl(sal,{present_days:6,absent_days:15,ot_hours:1,late_cut_minutes:345,left_job:true},['2026-11-09'],'2026-11');
  ok('A1. Left, monthly staff: 6 days × 600 + 1 h OT − late 345 = ₹3,315; no Sundays or holidays', left.total_payable===3315&&left.base_pay===3600&&left.holiday_pay===0, JSON.stringify(left));
  const lab=cl({worker_group:'labour',daily_rate:430},{present_days:6,absent_days:15,ot_hours:9,joined_day:'2026-11-24'},['2026-11-09','2026-11-10','2026-11-11','2026-11-12'],'2026-11');
  ok('A2. Labour joining 24 Nov: no Diwali holiday pay (they were before joining) → ₹3,064', lab.holiday_pay===0&&lab.total_payable===3064, JSON.stringify(lab));
  const lab2=cl({worker_group:'labour',daily_rate:430},{present_days:20,joined_day:'2026-07-01'},['2026-11-09','2026-11-10'],'2026-11');
  ok('A3. Labour who joined before the month: holidays paid as before', lab2.holiday_pay===860, JSON.stringify(lab2));
  const fj=cl({worker_group:'fixed_production_nl',monthly_salary:18000},{present_days:20,absent_days:2,joined_day:'2026-11-06'},0,'2026-11');
  ok('A4. Monthly staff joining on the 6th: 5 days before joining + 2 absent after are cut (7 × 600) → ₹13,800', fj.total_payable===13800, JSON.stringify(fj));
  const old=cl({worker_group:'fixed_production_nl',monthly_salary:18000},{present_days:20,absent_days:3},0,'2026-11');
  ok('A5. No joining date this month and not Left: unchanged (18,000 − 3 × 600)', old.total_payable===16200, JSON.stringify(old));
  // Live, rolled back
  const db=dbm.getDB(); const c=await db.pool.connect();
  db.get=async(s,p=[])=>(await c.query(s,p)).rows[0]||null; db.all=async(s,p=[])=>(await c.query(s,p)).rows; db.run=async(s,p=[])=>c.query(s,p); db.withTransaction=async(fn)=>fn(c);
  const h=(path,m)=>router.stack.find(l=>l.route&&l.route.path===path&&l.route.methods[m]).route.stack.slice(-1)[0].handle;
  const call=(fn,req)=>new Promise((res,rej)=>{const r={code:200,status(x){this.code=x;return this},json(b){res({code:this.code,body:b})}};Promise.resolve(fn({user:{id:1,role:'owner'},params:{id:'10'},query:{},body:{},...req},r)).catch(rej)});
  try{
    await c.query('BEGIN'); await c.query("SET LOCAL lock_timeout='3s'"); await c.query("SET LOCAL statement_timeout='60s'");
    const tot=async()=>Object.fromEntries((await db.all('SELECT employee_id,total_payable FROM payroll_lines WHERE run_id=10')).map(r=>[r.employee_id,Number(r.total_payable)]));
    const before=await tot();
    await db.run('DELETE FROM payroll_lines WHERE run_id=10 AND employee_id=9');
    const miss=(await call(h('/runs/:id/missing-workers','get'),{})).body.missing;
    ok('B1. With Mukesh taken out, the report check names him with 6 days present', miss.some(m=>m.employee_id===9&&m.present_days===6), JSON.stringify(miss));
    const add=await call(h('/runs/:id/add-employee','post'),{body:{employee_id:9}});
    const line=await db.get('SELECT * FROM payroll_lines WHERE run_id=10 AND employee_id=9');
    ok('B2. Adding him fills his attendance from the report (6 present, 15 absent, 1 h OT, 345 late min)', add.code===201&&Number(line.present_days)===6&&Number(line.absent_days)===15&&Number(line.ot_hours)===1&&Number(line.late_cut_minutes)===345, JSON.stringify({add,line}));
    const save=await call(h('/runs/:id/attendance','put'),{body:{lines:[{id:line.id,left_job:true,remarks:'left after week 1'}]}});
    const after=await db.get('SELECT * FROM payroll_lines WHERE run_id=10 AND employee_id=9');
    ok('B3. Ticking Left saves and prices him ₹3,315 with absent days left as the report says (15)', save.code===200&&after.left_job===true&&Number(after.total_payable)===3315&&Number(after.absent_days)===15, JSON.stringify({save,after}));
    const t=await tot();
    ok('B4. Kalavati reprices to ₹3,064 (no holidays before her 24 Nov joining)', t[2]===3064, JSON.stringify(t[2]));
    const others=Object.keys(before).filter(k=>!['2','9'].includes(String(k))&&before[k]!==t[k]);
    ok('B5. Every other worker is unchanged', !others.length, JSON.stringify(others.map(k=>[k,before[k],t[k]])));
    const log=await db.get("SELECT changes::text c FROM payroll_change_log WHERE run_id=10 ORDER BY id DESC LIMIT 1");
    ok('B6. The Left tick is in the change log', /Left/.test(log.c), log.c);
    await c.query('ROLLBACK');
    const end=await tot();
    ok('C. rolled back — November run as before', JSON.stringify(end)===JSON.stringify(before), JSON.stringify({end,before}));
  }catch(e){await c.query('ROLLBACK').catch(()=>{});ok('live checks ran',false,e.stack)}
  finally{c.release();await db.pool.end()}
  console.log(failed?`\n${failed} CHECK(S) FAILED`:'\nALL PASS (rolled back — nothing kept)'); process.exit(failed?1:0);
})();
