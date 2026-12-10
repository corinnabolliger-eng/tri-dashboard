/* Editing the plan in the browser + cycle-based recovery weeks + special blocks.
 *
 * - Moving sessions: drag a session to another day, or click it to move it to any day of any
 *   planned week. Changes are kept in THIS browser until you download the updated
 *   training-plan.json and upload it to docs/ in your repo.
 * - Cycle: last period start + cycle length are stored only in this browser (never in the repo).
 *   Recovery window = 5 days before the expected period + first 2 days of the period.
 * - Blocks: "blocks" in config.json, e.g. a training camp.
 */
"use strict";

const EDIT_KEY = "tri-plan-edits-v1";
const CYCLE_KEY = "tri-cycle-v1";
let TP_BASE = null;     // hash of training-plan.json as published
let TP_EDITS = 0;       // number of local changes

/* ------------------------------------------------------------------ loading */
function hashText(t) { let h = 5381; for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) | 0; return String(h >>> 0); }

async function loadTrainingPlan() {
  let text = null;
  try { const r = await fetch("training-plan.json", { cache: "no-store" }); if (r.ok) text = await r.text(); } catch {}
  if (!text) return null;
  TP_BASE = hashText(text);
  let plan = JSON.parse(text);
  try {
    const saved = JSON.parse(store.get(EDIT_KEY) || "null");
    // local edits only apply to the version they were made on; after you upload the export they're dropped
    if (saved && saved.base === TP_BASE && saved.plan) { plan = saved.plan; TP_EDITS = saved.count || 0; }
    else if (saved) store.del(EDIT_KEY);
  } catch { store.del(EDIT_KEY); }
  return plan;
}

function saveEdits() {
  store.set(EDIT_KEY, JSON.stringify({ base: TP_BASE, count: TP_EDITS, plan: TP }));
}

function resetEdits() {
  store.del(EDIT_KEY);
  location.reload();
}

/* ------------------------------------------------------------------ moving */
function moveSession(fromMonday, fromDay, idx, toMonday, toDay) {
  const src = TP.weeks[fromMonday] && TP.weeks[fromMonday].days[fromDay];
  const dstWeek = TP.weeks[toMonday];
  if (!src || !dstWeek || idx < 0 || idx >= src.length) return;
  if (fromMonday === toMonday && fromDay === toDay) return;
  const [item] = src.splice(idx, 1);
  (dstWeek.days[toDay] = dstWeek.days[toDay] || []).push(item);
  TP_EDITS++;
  saveEdits();
  refreshPlanViews();
}

function refreshPlanViews() {
  COACH = null;
  renderCoach();
  renderPlan();
}

function openMoveDialog(fromMonday, fromDay, idx) {
  const item = TP.weeks[fromMonday].days[fromDay][idx];
  const s = normalise(item);
  const dlg = document.getElementById("move-dlg");
  const weeks = Object.keys(TP.weeks).filter((m) => addDays(m, 6) >= TODAY).sort();
  dlg.querySelector(".mv-title").textContent = `${s.name} · ${fmtHM(s.mins * 60)}`;
  dlg.querySelector(".mv-from").textContent = `Currently: ${fromDay} ${fmtDay(addDays(fromMonday, PLAN_DAYS.indexOf(fromDay)))}`;
  const wsel = dlg.querySelector("#mv-week");
  wsel.innerHTML = weeks.map((m) => {
    const wk = TP.weeks[m];
    const cyc = cycleWeek(m).recovery ? " · cycle recovery" : "";
    return `<option value="${m}"${m === fromMonday ? " selected" : ""}>Week of ${fmtDay(m)} ${parse(m).getFullYear()}${wk.label ? ` · ${esc(wk.label)}` : ""}${cyc}</option>`;
  }).join("");
  const dsel = dlg.querySelector("#mv-day");
  const fillDays = () => {
    const m = wsel.value;
    dsel.innerHTML = PLAN_DAYS.map((d, i) => {
      const date = addDays(m, i);
      const c = cycleDay(date);
      return `<option value="${d}"${d === fromDay && m === fromMonday ? " selected" : ""}>${d} ${fmtDay(date)}${c ? ` · ${c.label}` : ""}${(TP.weeks[m].days[d] || []).length ? "" : " · rest day"}</option>`;
    }).join("");
  };
  wsel.onchange = fillDays;
  fillDays();
  dlg.querySelector("#mv-ok").onclick = (e) => { e.preventDefault(); dlg.close(); moveSession(fromMonday, fromDay, idx, wsel.value, dsel.value); };
  dlg.querySelector("#mv-cancel").onclick = (e) => { e.preventDefault(); dlg.close(); };
  dlg.showModal();
}

// wire drag & drop + click on the rendered week
function bindPlanEditing(w) {
  const el = document.getElementById("plan");
  if (w.source !== "yours") return;
  el.querySelectorAll(".sess[data-day]").forEach((node) => {
    node.addEventListener("dragstart", (e) => {
      e.dataTransfer.setData("text/plain", JSON.stringify({ m: w.monday, d: node.dataset.day, i: +node.dataset.idx }));
      e.dataTransfer.effectAllowed = "move";
      node.classList.add("dragging");
    });
    node.addEventListener("dragend", () => node.classList.remove("dragging"));
    node.addEventListener("click", () => openMoveDialog(w.monday, node.dataset.day, +node.dataset.idx));
    node.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openMoveDialog(w.monday, node.dataset.day, +node.dataset.idx); } });
  });
  el.querySelectorAll(".pday[data-day]").forEach((day) => {
    day.addEventListener("dragover", (e) => { e.preventDefault(); day.classList.add("drop"); });
    day.addEventListener("dragleave", () => day.classList.remove("drop"));
    day.addEventListener("drop", (e) => {
      e.preventDefault(); day.classList.remove("drop");
      try { const s = JSON.parse(e.dataTransfer.getData("text/plain")); moveSession(s.m, s.d, s.i, w.monday, day.dataset.day); } catch {}
    });
  });
}

/* ------------------------------------------------------------------ export */
function compactPlanJSON(d) {
  const j = (x) => JSON.stringify(x);
  const lines = ["{"];
  if (d._help) lines.push('  "_help": [', d._help.map((x) => "    " + j(x)).join(",\n"), "  ],");
  lines.push('  "workouts": {', Object.entries(d.workouts || {}).map(([k, v]) => `    ${j(k)}: ${j(v)}`).join(",\n"), "  },");
  lines.push('  "weeks": {');
  lines.push(Object.keys(d.weeks).sort().map((k) => {
    const v = d.weeks[k];
    const inner = ["label", "phase", "comment", "run_limit_km", "long_run_limit_km"].filter((key) => key in v).map((key) => `      ${j(key)}: ${j(v[key])}`);
    const days = PLAN_DAYS.map((dn) => `        ${j(dn)}: ${j(v.days[dn] || [])}`).join(",\n");
    inner.push('      "days": {\n' + days + "\n      }");
    return `    ${j(k)}: {\n` + inner.join(",\n") + "\n    }";
  }).join(",\n"));
  lines.push("  }", "}");
  return lines.join("\n") + "\n";
}

function downloadPlan() {
  const blob = new Blob([compactPlanJSON(TP)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "training-plan.json";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function editBarHtml() {
  if (!TP_EDITS) return "";
  return `<div class="editbar"><span><b>${TP_EDITS} change${TP_EDITS > 1 ? "s" : ""}</b> saved in this browser only.
    Download the file and upload it to <code>docs/</code> in your repo to keep them everywhere.</span>
    <span class="eb-actions"><button type="button" id="eb-dl">Download training-plan.json</button>
    <button type="button" class="ghost" id="eb-reset">Discard changes</button></span></div>`;
}
function bindEditBar() {
  const dl = document.getElementById("eb-dl");
  if (dl) dl.onclick = downloadPlan;
  const rs = document.getElementById("eb-reset");
  if (rs) rs.onclick = () => { if (document.getElementById("eb-reset").dataset.armed) resetEdits(); else { rs.dataset.armed = "1"; rs.textContent = "Click again to discard"; } };
}

/* ------------------------------------------------------------------ cycle */
function cycleSettings() {
  try { const c = JSON.parse(store.get(CYCLE_KEY) || "null"); if (c && /^\d{4}-\d{2}-\d{2}$/.test(c.start)) return { start: c.start, len: Math.max(20, Math.min(40, +c.len || 28)) }; } catch {}
  return null;
}
// all expected period starts around a date
function periodStarts(fromDate, toDate) {
  const c = cycleSettings();
  if (!c) return [];
  const out = [];
  let k = Math.floor(daysBetween(c.start, fromDate) / c.len) - 1;
  for (; ; k++) {
    const p = addDays(c.start, k * c.len);
    if (p > addDays(toDate, 6)) break;
    if (addDays(p, 2) >= fromDate) out.push(p);
  }
  return out;
}
// label for a single day: recovery window = 5 days before period + first 2 period days
function cycleDay(date) {
  for (const p of periodStarts(addDays(date, -7), addDays(date, 7))) {
    const off = daysBetween(p, date);
    if (off >= -5 && off <= -1) return { kind: "recovery", label: "Recovery (cycle)" };
    if (off >= 0 && off <= 1) return { kind: "period", label: `Recovery (cycle) · period day ${off + 1}` };
  }
  return null;
}
// a planned week counts as a cycle recovery week when 4+ of its days are in the window
function cycleWeek(monday) {
  let n = 0;
  for (let i = 0; i < 7; i++) if (cycleDay(addDays(monday, i))) n++;
  return { recovery: n >= 4, days: n };
}
function nextRecoveryWindow() {
  const p = periodStarts(TODAY, addDays(TODAY, 60)).find((x) => addDays(x, 1) >= TODAY);
  return p ? { from: addDays(p, -5), to: addDays(p, 1) } : null;
}
function openCycleDialog() {
  const dlg = document.getElementById("cycle-dlg");
  const c = cycleSettings() || { start: "", len: 28 };
  dlg.querySelector("#cy-start").value = c.start;
  dlg.querySelector("#cy-len").value = c.len;
  dlg.querySelector("#cy-ok").onclick = (e) => {
    e.preventDefault();
    const start = dlg.querySelector("#cy-start").value, len = +dlg.querySelector("#cy-len").value || 28;
    if (start) store.set(CYCLE_KEY, JSON.stringify({ start, len })); else store.del(CYCLE_KEY);
    dlg.close(); refreshPlanViews();
  };
  dlg.querySelector("#cy-cancel").onclick = (e) => { e.preventDefault(); dlg.close(); };
  dlg.showModal();
}
function cycleLineHtml() {
  const c = cycleSettings();
  if (!c) return `<button type="button" class="linkbtn" id="cy-open"><i class="cycdot"></i>Set up cycle-based recovery weeks</button>`;
  const nx = nextRecoveryWindow();
  return `<span class="muted"><i class="cycdot"></i>Next recovery window: ${nx ? `${fmtDayLong(nx.from)} – ${fmtDayLong(nx.to)}` : "–"}</span>
    <button type="button" class="linkbtn" id="cy-open">Edit cycle</button>`;
}

/* ------------------------------------------------------------------ blocks (config.json) */
function blockFor(date) {
  return (CONFIG.blocks || []).find((b) => date >= b.from && date <= b.to) || null;
}
function blocksInWeek(monday) {
  const sunday = addDays(monday, 6);
  return (CONFIG.blocks || []).filter((b) => b.from <= sunday && b.to >= monday);
}
