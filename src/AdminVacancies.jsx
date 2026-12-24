import { useCallback, useEffect, useState } from "react";
import { Check, ChevronLeft, ChevronRight, Info, Moon, Sun, UserMinus } from "lucide-react";

async function adminPost(path, body) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  if (!res.ok) throw new Error((json && json.error) || "요청에 실패했어요.");
  return json;
}

function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + n);
  return dt.toISOString().slice(0, 10);
}
function todayKst() {
  return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}
function mondayOf(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return addDays(dateStr, -((dow + 6) % 7));
}
const shortDate = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

const labelStyle = { display: "block", fontSize: 12, color: "var(--ink-soft)", marginBottom: 4 };

/* ===================== 퇴사 처리 (대체자 없이) ===================== */
export function RetireEmployeeCard({ pin, employees, onRefresh }) {
  const active = (employees || []).filter((e) => e.active !== false);
  const [empId, setEmpId] = useState("");
  const [date, setDate] = useState(todayKst());
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const target = active.find((e) => String(e.id) === String(empId));

  async function run() {
    if (!target) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await adminPost("/api/admin/retire-employee", { pin, empId: target.id, effectiveDate: date });
      setMsg({
        ok: true,
        text: `${res.retired.name}님을 퇴사 처리했어요. ${res.effectiveDate} 이후 근무 ${res.removedShifts}건을 삭제했어요. 아래 '빈 근무'에서 비는 근무를 확인하세요.`,
      });
      setEmpId("");
      setConfirming(false);
      if (onRefresh) await onRefresh();
    } catch (e) {
      setMsg({ ok: false, text: e.message });
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card" style={{ padding: "14px 16px", marginTop: 14 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12, fontWeight: 600 }}>
        <UserMinus size={16} /> 퇴사 처리
      </div>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
        <div style={{ flex: 1, minWidth: 150 }}>
          <label style={labelStyle} htmlFor="retire-emp">직원</label>
          <select id="retire-emp" value={empId} onChange={(e) => { setEmpId(e.target.value); setConfirming(false); setMsg(null); }} style={{ width: "100%" }}>
            <option value="">직원 선택</option>
            {active.map((e) => (
              <option key={e.id} value={e.id}>{e.name}</option>
            ))}
          </select>
        </div>
        <div style={{ minWidth: 150 }}>
          <label style={labelStyle} htmlFor="retire-date">퇴사일</label>
          <input id="retire-date" type="date" value={date} onChange={(e) => { setDate(e.target.value); setConfirming(false); }} style={{ width: "100%" }} />
        </div>
        {!confirming && (
          <button className="btn" disabled={!target || !date} onClick={() => setConfirming(true)}>
            퇴사 처리
          </button>
        )}
      </div>
      {confirming && target && (
        <div style={{ marginTop: 12, padding: "10px 12px", border: "1px solid var(--line)", borderRadius: 8, fontSize: 13 }}>
          <div style={{ marginBottom: 8 }}>
            <strong>{target.name}</strong>님을 퇴사 처리할까요? {date} 이후 근무는 삭제돼요. 이 작업은 되돌릴 수 없어요.
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn" onClick={run} disabled={busy} style={{ color: "var(--clay)" }}>
              {busy ? "처리 중..." : "네, 퇴사 처리해요"}
            </button>
            <button className="btn btn-ghost" onClick={() => setConfirming(false)} disabled={busy}>취소</button>
          </div>
        </div>
      )}
      <p style={{ fontSize: 12, color: "var(--ink-soft)", margin: "10px 0 0", lineHeight: 1.5 }}>
        퇴사일 이후 근무는 삭제되고 다음 자동 생성부터 제외돼요. 지난 기록은 그대로 남아요. 새 직원이 들어오면 '자리 교체'를 쓰세요.
      </p>
      {msg && (
        <div role="status" style={{ marginTop: 10, fontSize: 13, color: msg.ok ? "var(--ink)" : "var(--clay)" }}>
          {msg.text}
        </div>
      )}
    </div>
  );
}

/* ===================== 빈 근무 ===================== */
function SlotChip({ period, code }) {
  const night = period === "야간";
  return (
    <span className={`chip ${night ? "chip-night" : "chip-day"}`}>
      {night ? <Moon size={11} /> : <Sun size={11} />}
      <span className="chip-code">{night ? "야" : "주"}{code}</span>
    </span>
  );
}

export function VacantShiftsPanel({ pin, initialMonday, onRefresh }) {
  const [monday, setMonday] = useState(mondayOf(initialMonday || todayKst()));
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [filled, setFilled] = useState({});
  const [openKey, setOpenKey] = useState(null);
  const [cands, setCands] = useState({});
  const [assignError, setAssignError] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await adminPost("/api/admin/vacant-shifts", { pin, weekStart: monday }));
    } catch (e) {
      setData(null);
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [pin, monday]);

  useEffect(() => {
    setFilled({});
    setOpenKey(null);
    setCands({});
    setAssignError(null);
    load();
  }, [load]);

  const keyOf = (v) => `${v.date}|${v.period}|${v.code}`;
  const vacancies = data ? data.vacancies : [];
  const left = vacancies.filter((v) => !filled[keyOf(v)]).length;

  async function toggleOpen(v) {
    const key = keyOf(v);
    setAssignError(null);
    if (openKey === key) {
      setOpenKey(null);
      return;
    }
    setOpenKey(key);
    if (!cands[key]) {
      try {
        const res = await adminPost("/api/admin/vacancy-candidates", { pin, date: v.date, period: v.period, code: v.code });
        setCands((c) => ({ ...c, [key]: res }));
      } catch (e) {
        setCands((c) => ({ ...c, [key]: { error: e.message, candidates: [], blocked: [] } }));
      }
    }
  }

  async function assign(v, cand) {
    setBusy(true);
    setAssignError(null);
    try {
      await adminPost("/api/admin/set-shift", { pin, empId: cand.empId, date: v.date, code: v.code, period: v.period });
      setFilled((f) => ({ ...f, [keyOf(v)]: cand.name }));
      setOpenKey(null);
      if (onRefresh) await onRefresh();
    } catch (e) {
      setAssignError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card" style={{ padding: "14px 16px", marginTop: 14 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
        <div style={{ fontWeight: 600 }}>빈 근무</div>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <button className="btn btn-ghost" aria-label="이전 주" onClick={() => setMonday(addDays(monday, -7))}><ChevronLeft size={16} /></button>
          <span style={{ fontFamily: "var(--font-mono)", fontSize: 13, minWidth: 96, textAlign: "center" }}>
            {shortDate(monday)} ~ {shortDate(addDays(monday, 6))}
          </span>
          <button className="btn btn-ghost" aria-label="다음 주" onClick={() => setMonday(addDays(monday, 7))}><ChevronRight size={16} /></button>
        </div>
      </div>

      {loading && <div style={{ fontSize: 13, color: "var(--ink-soft)" }}>불러오는 중...</div>}
      {error && <div style={{ fontSize: 13, color: "var(--clay)" }}>{error}</div>}
      {data && !data.generated && (
        <div style={{ fontSize: 13, color: "var(--ink-soft)", display: "flex", gap: 6, alignItems: "center" }}>
          <Info size={14} /> 이 주는 아직 생성되지 않았어요.
        </div>
      )}
      {data && data.generated && (
        <div aria-live="polite" style={{ fontSize: 13, marginBottom: 6, color: left > 0 ? "var(--clay)" : "var(--ink)", display: "flex", gap: 6, alignItems: "center" }}>
          {left > 0 ? <Info size={14} /> : <Check size={14} />}
          {left > 0 ? `아무도 맡지 않은 근무가 ${left}건 있어요` : "비어 있는 근무가 없어요"}
        </div>
      )}

      {data && data.generated && vacancies.map((v) => {
        const key = keyOf(v);
        const who = filled[key];
        const c = cands[key];
        return (
          <div key={key} style={{ borderTop: "1px solid var(--line)", padding: "9px 0" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <span style={{ fontFamily: "var(--font-mono)", fontSize: 13, minWidth: 66 }}>{shortDate(v.date)} ({v.dow})</span>
              <SlotChip period={v.period} code={v.code} />
              <span style={{ fontSize: 12, color: "var(--ink-soft)", flex: 1 }}>{v.time || ""}</span>
              {who ? (
                <span style={{ fontSize: 13, display: "inline-flex", alignItems: "center", gap: 4 }}><Check size={14} /> {who} 배정됨</span>
              ) : (
                <button className="btn btn-ghost" onClick={() => toggleOpen(v)} aria-expanded={openKey === key}>
                  {openKey === key ? "닫기" : "채우기"}
                </button>
              )}
            </div>
            {openKey === key && !who && (
              <div style={{ marginTop: 8, padding: "8px 12px", background: "var(--surface-2)", borderRadius: 8 }}>
                {!c && <div style={{ fontSize: 13, color: "var(--ink-soft)" }}>후보를 찾는 중...</div>}
                {c && c.error && <div style={{ fontSize: 13, color: "var(--clay)" }}>{c.error}</div>}
                {c && !c.error && (
                  <>
                    <div style={{ fontSize: 12, color: "var(--ink-soft)", marginBottom: 4 }}>
                      후보 · 휴식 {c.minRestHours}시간 이상 확보되는 직원
                    </div>
                    {c.candidates.length === 0 && <div style={{ fontSize: 13 }}>배정할 수 있는 직원이 없어요.</div>}
                    {c.candidates.map((p) => (
                      <div key={p.empId} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, padding: "5px 0", fontSize: 13 }}>
                        <span><strong>{p.name}</strong> <span style={{ color: "var(--ink-soft)" }}>· {p.note}</span></span>
                        <button className="btn" disabled={busy} onClick={() => assign(v, p)}>배정</button>
                      </div>
                    ))}
                    {c.blocked.map((p) => (
                      <div key={p.empId} style={{ display: "flex", justifyContent: "space-between", gap: 8, padding: "5px 0", fontSize: 12, color: "var(--ink-soft)", borderTop: "1px solid var(--line)" }}>
                        <span>{p.name} · {p.reason}</span>
                        <span>선택 불가</span>
                      </div>
                    ))}
                  </>
                )}
                {assignError && <div style={{ fontSize: 13, color: "var(--clay)", marginTop: 6 }}>{assignError}</div>}
              </div>
            )}
          </div>
        );
      })}
      {data && data.generated && (
        <p style={{ fontSize: 12, color: "var(--ink-soft)", margin: "10px 0 0" }}>
          근무 원본에는 있지만 이번 주에 아무도 맡지 않은 근무예요. 배정하면 휴식 규칙을 한 번 더 확인해요.
        </p>
      )}
    </div>
  );
}
