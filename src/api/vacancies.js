import { touchChanged } from "./changeTracker.js";
import { rosterFor } from "./generateNextWeek.js";
import { HOURS_TABLE, MIN_REST_HOURS, restHoursBetweenAdjacentDays, dateAddShared } from "./restCheck.js";

const WEEKDAY_ORDER = ["월", "화", "수", "목", "금", "토", "일"];
const DOW_KO = ["일", "월", "화", "수", "목", "금", "토"];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function authError(env, pin) {
  if (!env.ADMIN_PIN) {
    return Response.json({ error: "관리자 기능이 아직 설정되지 않았어요 (ADMIN_PIN 미설정)." }, { status: 500 });
  }
  if (!pin || pin !== env.ADMIN_PIN) {
    return Response.json({ error: "비밀번호가 올바르지 않아요." }, { status: 403 });
  }
  return null;
}
async function readBody(request) {
  try {
    return (await request.json()) || {};
  } catch {
    return null;
  }
}
function isRealDate(s) {
  if (typeof s !== "string" || !DATE_RE.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}
function dowOf(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  return DOW_KO[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}
function hhmm(minutes) {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}
function timeLabel(code, period) {
  const entry = HOURS_TABLE[code];
  const spec = entry && (period === "야간" ? entry.night : entry.day);
  return spec ? `${hhmm(spec[0])}–${hhmm(spec[1])}` : null;
}
function todayKst() {
  return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

// POST /api/admin/vacant-shifts  { pin, weekStart }
// Every week, each seat's shifts are done by whoever sits in that seat, so the
// full set of (day, 주간/야간, code) slots is the union of all seat templates.
// A slot is "vacant" when nobody holds it in `shifts` that week.
export async function handleVacantShifts(request, env) {
  const body = await readBody(request);
  if (!body) return Response.json({ error: "잘못된 요청 형식이에요." }, { status: 400 });
  const denied = authError(env, body.pin);
  if (denied) return denied;
  const { weekStart } = body;
  if (!isRealDate(weekStart) || dowOf(weekStart) !== "월") {
    return Response.json({ error: "weekStart는 월요일 날짜(YYYY-MM-DD)여야 해요." }, { status: 400 });
  }

  const db = env.DB;
  const weekEnd = dateAddShared(weekStart, 6);
  const roster = rosterFor(weekStart);
  const [tplRes, heldRes] = await Promise.all([
    db
      .prepare(
        `SELECT DISTINCT dow, period, code FROM ${roster.templateTable}
         WHERE period IS NOT NULL AND period != '' AND code IS NOT NULL AND code != ''`
      )
      .all(),
    db.prepare("SELECT date, period, code FROM shifts WHERE date >= ? AND date <= ?").bind(weekStart, weekEnd).all(),
  ]);

  const perDate = {};
  const held = new Set();
  for (const r of heldRes.results) {
    perDate[r.date] = (perDate[r.date] || 0) + 1;
    held.add(`${r.date}|${r.period}|${r.code}`);
  }
  // A week only counts as generated when some day has a full set of rows.
  const generated = Object.values(perDate).some((n) => n > 5);
  if (!generated) return Response.json({ weekStart, weekEnd, generated: false, vacancies: [] });

  const dateOfDow = {};
  WEEKDAY_ORDER.forEach((d, i) => (dateOfDow[d] = dateAddShared(weekStart, i)));
  const seen = new Set();
  const vacancies = [];
  for (const t of tplRes.results) {
    const date = dateOfDow[t.dow];
    if (!date) continue;
    const key = `${date}|${t.period}|${t.code}`;
    if (seen.has(key) || held.has(key)) continue;
    seen.add(key);
    vacancies.push({ date, dow: t.dow, period: t.period, code: t.code, time: timeLabel(t.code, t.period) });
  }
  vacancies.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      (a.period === b.period ? 0 : a.period === "주간" ? -1 : 1) ||
      a.code.localeCompare(b.code)
  );
  return Response.json({ weekStart, weekEnd, generated: true, vacancies });
}

// POST /api/admin/vacancy-candidates  { pin, date, period, code }
// Who could take this slot? Only a convenience list: the real check still runs
// when the shift is assigned through /api/admin/set-shift.
export async function handleVacancyCandidates(request, env) {
  const body = await readBody(request);
  if (!body) return Response.json({ error: "잘못된 요청 형식이에요." }, { status: 400 });
  const denied = authError(env, body.pin);
  if (denied) return denied;
  const { date, period, code } = body;
  if (!isRealDate(date) || !["주간", "야간"].includes(period) || !code || typeof code !== "string") {
    return Response.json({ error: "필수 항목이 빠졌어요." }, { status: 400 });
  }

  const db = env.DB;
  const prevDate = dateAddShared(date, -1);
  const nextDate = dateAddShared(date, 1);
  const [empRes, shiftRes] = await Promise.all([
    db.prepare("SELECT id, name FROM employees WHERE active = 1").all(),
    db
      .prepare("SELECT date, emp_id, code, period FROM shifts WHERE date IN (?, ?, ?)")
      .bind(prevDate, date, nextDate)
      .all(),
  ]);

  const byEmp = {};
  for (const r of shiftRes.results) {
    // "비번" marker rows mean "off", the same as having no row.
    if (r.code === "비번") continue;
    (byEmp[r.emp_id] = byEmp[r.emp_id] || {})[r.date] = r;
  }

  const candidates = [];
  const blocked = [];
  for (const emp of empRes.results) {
    const mine = byEmp[emp.id] || {};
    if (mine[date]) continue; // already working that day
    const prev = mine[prevDate] || null;
    const next = mine[nextDate] || null;

    let reason = null;
    if (next && period === "야간" && next.period === "주간") {
      reason = `다음날 주간 근무(${next.code})가 있어서 밤샘 근무가 이어져요`;
    } else if (prev && prev.period === "야간" && period === "주간") {
      reason = `전날 야간 근무(${prev.code})가 있어서 밤샘 근무가 이어져요`;
    } else {
      const restNext = next ? restHoursBetweenAdjacentDays(code, period, next.code, next.period) : null;
      const restPrev = prev ? restHoursBetweenAdjacentDays(prev.code, prev.period, code, period) : null;
      if (restNext !== null && restNext < MIN_REST_HOURS) reason = `다음날 근무(${next.code})와 휴식 ${restNext}시간뿐이에요`;
      else if (restPrev !== null && restPrev < MIN_REST_HOURS) reason = `전날 근무(${prev.code})와 휴식 ${restPrev}시간뿐이에요`;
    }

    if (reason) {
      blocked.push({ empId: emp.id, name: emp.name, reason });
      continue;
    }
    const parts = [];
    if (prev) parts.push(`전날 ${prev.code}`);
    if (next) parts.push(`다음날 ${next.code}`);
    candidates.push({ empId: emp.id, name: emp.name, note: parts.length ? parts.join(" · ") : "전후 근무 없음", busy: parts.length });
  }
  candidates.sort((a, b) => a.busy - b.busy || a.name.localeCompare(b.name, "ko"));
  blocked.sort((a, b) => a.name.localeCompare(b.name, "ko"));
  return Response.json({
    candidates: candidates.slice(0, 15).map(({ busy, ...c }) => c),
    blocked: blocked.slice(0, 6),
    minRestHours: MIN_REST_HOURS,
  });
}

// POST /api/admin/retire-employee  { pin, empId, effectiveDate? }
// Retire without a replacement: stop generating shifts for this person, remove
// their shifts from effectiveDate on, keep everything before it. Their rotation
// seat (anchor rows) is kept so the seat can be taken over later.
export async function handleRetireEmployee(request, env) {
  const body = await readBody(request);
  if (!body) return Response.json({ error: "잘못된 요청 형식이에요." }, { status: 400 });
  const denied = authError(env, body.pin);
  if (denied) return denied;
  const { empId } = body;
  const effectiveDate = body.effectiveDate || todayKst();
  if (!empId) return Response.json({ error: "필수 항목이 빠졌어요." }, { status: 400 });
  if (!isRealDate(effectiveDate)) {
    return Response.json({ error: "퇴사일은 YYYY-MM-DD 형식이어야 해요." }, { status: 400 });
  }

  const db = env.DB;
  const emp = await db.prepare("SELECT id, name, active FROM employees WHERE id = ?").bind(empId).first();
  if (!emp) return Response.json({ error: "해당 직원을 찾을 수 없어요." }, { status: 404 });
  if (emp.active === 0 || emp.active === false) {
    return Response.json({ error: `${emp.name}님은 이미 퇴사 또는 휴직 처리된 직원이에요.` }, { status: 409 });
  }

  const doomed = await db
    .prepare("SELECT date, dow, code, period, label FROM shifts WHERE emp_id = ? AND date >= ?")
    .bind(emp.id, effectiveDate)
    .all();
  const now = new Date().toISOString();
  const reason = `퇴사 처리 (퇴사일 ${effectiveDate})`;
  const statements = [
    db.prepare("UPDATE employees SET active = 0 WHERE id = ?").bind(emp.id),
    db.prepare("DELETE FROM shifts WHERE emp_id = ? AND date >= ?").bind(emp.id, effectiveDate),
    ...doomed.results.map((s) =>
      db
        .prepare(
          `INSERT INTO shift_edit_log
           (created_at, emp_id, emp_name, date, dow, old_code, old_period, old_label, new_code, new_period, new_label, reason)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?)`
        )
        .bind(now, emp.id, emp.name, s.date, s.dow, s.code, s.period, s.label, reason)
    ),
  ];
  await db.batch(statements);
  await touchChanged(db);

  return Response.json({ retired: { id: emp.id, name: emp.name }, effectiveDate, removedShifts: doomed.results.length });
}
