/*
 * Vineland Clinical Suite - Educational Edition
 * =============================================
 * FOR EDUCATIONAL AND TRAINING PURPOSES ONLY. Not a medical device and not a
 * substitute for professional clinical judgment. Do NOT enter real, identifiable,
 * or sensitive personal/patient data - use fictitious/sample data only. The authors
 * and contributors accept NO responsibility or liability for any use, misuse,
 * results, or decisions made based on this software. Provided "AS IS" without
 * warranty of any kind. See LICENSE and DISCLAIMER.md.
 */
'use strict';
/* ===== web API shim: same shape as the desktop preload, backed by fetch ===== */
async function _req(method, url, body) {
  try {
    const r = await fetch(url, { method, headers: body != null ? { 'Content-Type': 'application/json' } : {}, credentials: 'include', body: body != null ? JSON.stringify(body) : undefined });
    const txt = await r.text(); let d = {}; try { d = txt ? JSON.parse(txt) : {}; } catch (e) { d = {}; }
    if (!r.ok) return { ok: false, error: d.error || ('HTTP ' + r.status) };
    return { ok: true, data: d };
  } catch (e) { return { ok: false, error: e.message }; }
}
window.api = {
  patients: {
    list: (s) => _req('GET', '/api/patients?search=' + encodeURIComponent(s || '')),
    get: (id) => _req('GET', '/api/patients/' + id),
    add: (p) => _req('POST', '/api/patients', p),
    update: (id, patient) => _req('PUT', '/api/patients/' + id, patient),
    remove: (id) => _req('DELETE', '/api/patients/' + id),
  },
  sessions: {
    create: (patientId, examiner, sessionDate) => _req('POST', '/api/sessions', { patientId, examiner, sessionDate }),
    list: (patientId) => _req('GET', '/api/sessions?patientId=' + patientId),
  },
  results: {
    save: (r) => _req('POST', '/api/results', r),
    forSession: (sid) => _req('GET', '/api/results?sessionId=' + sid),
    forPatient: (pid) => _req('GET', '/api/results?patientId=' + pid),
  },
  report: {
    save: (sessionId, patientId, html, text) => _req('POST', '/api/report', { sessionId, patientId, html, text }),
    get: (sid) => _req('GET', '/api/report?sessionId=' + sid),
  },
  stats: { get: () => _req('GET', '/api/stats') },
};

/* ===================================================================
   Vineland Clinical Suite — renderer logic
   =================================================================== */

const SCALES = [
  { key: 'communication', name: 'مقياس التواصل', short: 'التواصل', icon: '💬', adaptive: true },
  { key: 'daily_living',  name: 'مهارات الحياة اليومية', short: 'الحياة اليومية', icon: '🏠', adaptive: true },
  { key: 'socialization', name: 'مقياس التنشئة الاجتماعية', short: 'التنشئة', icon: '🤝', adaptive: true },
  { key: 'motor',         name: 'المهارات الحركية', short: 'الحركية', icon: '🏃', adaptive: true },
  { key: 'maladaptive',   name: 'السلوك غير التكيفي', short: 'غير التكيفي', icon: '⚠️', adaptive: false },
  { key: 'depression',    name: 'مقياس بيك للاكتئاب (BDI)', short: 'الاكتئاب', icon: '🧩', adaptive: false },
  { key: 'final_report',  name: 'التقرير النهائي المتكامل', short: 'التقرير النهائي', icon: '📄', adaptive: false },
];
const scaleName = (k) => (SCALES.find(s => s.key === k) || {}).name || k;

const state = { user: null, view: 'dashboard', assess: { patientId: null, sessionId: null, scaleKey: 'communication' } };

/* ---------- tiny helpers ---------- */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function toast(msg, kind = '') {
  const t = $('#toast'); t.className = 'toast ' + kind; t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), 2600);
}
async function call(promise) {
  const res = await promise;
  if (!res || !res.ok) { toast((res && res.error) || 'حدث خطأ', 'bad'); throw new Error(res && res.error); }
  return res.data;
}
function fmtDate(s) { if (!s) return '—'; const d = new Date(s); return isNaN(d) ? s : d.toLocaleDateString('ar-EG', { year: 'numeric', month: 'short', day: 'numeric' }); }
function computeAge(dob, at) {
  if (!dob || !at) return { y: null, m: null };
  const a = new Date(dob), b = new Date(at);
  if (isNaN(a) || isNaN(b) || b < a) return { y: null, m: null };
  let y = b.getFullYear() - a.getFullYear(); let m = b.getMonth() - a.getMonth();
  if (b.getDate() < a.getDate()) m--; if (m < 0) { y--; m += 12; }
  return { y, m };
}

// ---- age-group auto-mapping + adult gating ----
const AGE_MAPS = {
  communication: [[0,'under1'],[1,'1'],[2,'2'],[4,'3'],[5,'5'],[6,'6'],[8,'7'],[200,'9']],
  daily_living:  [[0,'under1'],[1,'1'],[2,'2'],[3,'3'],[4,'4'],[5,'5'],[6,'6'],[7,'7'],[8,'8'],[10,'9'],[12,'11'],[15,'13'],[16,'16'],[18,'17']],
  socialization: [[0,'under1'],[2,'1'],[3,'3'],[4,'4'],[5,'5'],[6,'6'],[8,'7'],[9,'9'],[11,'10'],[14,'12'],[200,'15']],
  motor:         [[0,'under1'],[1,'1'],[2,'2'],[3,'3'],[4,'4'],[200,'5']],
};
function ageCategoryFor(scaleKey, years) {
  const map = AGE_MAPS[scaleKey]; if (!map || years == null) return null;
  for (const [maxY, val] of map) { if (years <= maxY) return val; }
  return null;
}
function patientAgeYears(p, ref) { return computeAge(p && p.dob, ref || new Date().toISOString()).y; }
function isOverEighteen(p) {
  const a = computeAge(p && p.dob, new Date().toISOString());
  if (a.y == null) return false;
  return (a.y * 12 + (a.m || 0)) > 216; // strictly more than 18 years
}
const ADAPTIVE_RESTRICTED = ['communication', 'daily_living', 'socialization', 'motor', 'maladaptive'];
function goDepression() { state.assess.scaleKey = 'depression'; state.assess.restore = null; renderAssess(); }
window.goDepression = goDepression;
// Trigger the embedded form's own export-to-file (Word/HTML/PDF) button.
function exportCurrentScale() {
  const fr = $('#a-frame');
  if (!fr) { toast('افتح المقياس أولاً', 'bad'); return; }
  try {
    autoCalculate(fr, state.assess.scaleKey);
    const doc = fr.contentDocument;
    const btns = [...doc.querySelectorAll('button')];
    const b = btns.find(x => /export|saveEntireCaseFile|print/i.test(x.getAttribute('onclick') || ''))
           || btns.find(x => /(Word|PDF|تصدير|حفظ كراسة)/i.test(x.textContent || ''));
    if (b) b.click(); else toast('لا يوجد خيار تصدير لهذا المقياس', 'bad');
  } catch (e) { toast('تعذّر التصدير: ' + e.message, 'bad'); }
}
window.exportCurrentScale = exportCurrentScale;

/* ===================================================================
   AUTH (web: multi-user login / register)
   =================================================================== */
async function bootAuth() {
  try {
    const r = await fetch('/api/auth/me', { credentials: 'include' });
    if (r.ok) { const d = await r.json(); return enterApp(d.username); }
  } catch (e) {}
  setTimeout(() => { const el = $('#login-user'); if (el) el.focus(); }, 60);
}
function _showLogin() { $('#register-box').classList.add('hidden'); $('#login-box').classList.remove('hidden'); $('#auth-error').textContent = ''; }
function _showRegister() { $('#login-box').classList.add('hidden'); $('#register-box').classList.remove('hidden'); $('#auth-error').textContent = ''; }
$('#to-register').onclick = (e) => { e.preventDefault(); _showRegister(); };
$('#to-login').onclick = (e) => { e.preventDefault(); _showLogin(); };
$('#login-btn').onclick = doLogin;
$('#login-pass').addEventListener('keydown', e => { if (e.key === 'Enter') doLogin(); });
async function doLogin() {
  const username = $('#login-user').value.trim(), password = $('#login-pass').value;
  const er = $('#auth-error'); er.textContent = '';
  const res = await _req('POST', '/api/auth/login', { username, password });
  if (!res.ok) { er.textContent = res.error || 'تعذّر الدخول'; return; }
  enterApp(res.data.username);
}
$('#reg-btn').onclick = async () => {
  const username = $('#reg-user').value.trim(), p = $('#reg-pass').value, p2 = $('#reg-pass2').value;
  const er = $('#auth-error'); er.textContent = '';
  if (!username) return er.textContent = 'أدخل اسم المستخدم';
  if (p.length < 8) return er.textContent = 'كلمة المرور ٨ أحرف على الأقل';
  if (p !== p2) return er.textContent = 'كلمتا المرور غير متطابقتين';
  if (!$('#reg-agree').checked) return er.textContent = 'يجب الموافقة على إقرار الاستخدام التعليمي أولاً';
  const res = await _req('POST', '/api/auth/register', { username, password: p });
  if (!res.ok) { er.textContent = res.error || 'تعذّر إنشاء الحساب'; return; }
  enterApp(res.data.username);
};
/* ---- sessionStorage helpers: persist assess state across page refreshes ---- */
function _saveAssessState() {
  try { sessionStorage.setItem('v_assess', JSON.stringify(state.assess)); } catch(e) {}
}
function _restoreAssessState() {
  try {
    const saved = sessionStorage.getItem('v_assess');
    if (saved) {
      const s = JSON.parse(saved);
      if (s.patientId) state.assess.patientId = s.patientId;
      if (s.sessionId) state.assess.sessionId = s.sessionId;
      if (s.scaleKey)  state.assess.scaleKey  = s.scaleKey;
      if (s.view)      state.view = s.view;
    }
  } catch(e) {}
}

/* ---- localStorage backup: persist saved results across server restarts ---- */
function _lsKey(sid) { return `vl_session_${sid}`; }
function _backupResult(sid, result) {
  try {
    const stored = JSON.parse(localStorage.getItem(_lsKey(sid)) || '{}');
    stored[result.scale_key] = {
      scale_key: result.scale_key, scale_name: result.scale_name,
      raw_total: result.raw_total, standard_score: result.standard_score,
      level_label: result.level_label, age_equivalent: result.age_equivalent,
      ts: Date.now()
    };
    localStorage.setItem(_lsKey(sid), JSON.stringify(stored));
  } catch(e) {}
}
function _getBackup(sid) {
  try { return JSON.parse(localStorage.getItem(_lsKey(sid)) || '{}'); } catch(e) { return {}; }
}

function enterApp(username) {
  state.user = username;
  _restoreAssessState();
  $('#auth-screen').classList.add('hidden');
  $('#app').classList.remove('hidden');
  $('#who').textContent = username;
  // Return to whatever screen was active before the refresh
  const resumeView = state.view || 'dashboard';
  navigate(resumeView);
}
$('#lock-btn').onclick = async () => { await _req('POST', '/api/auth/logout'); location.reload(); };

/* ===================================================================
   NAVIGATION
   =================================================================== */
$$('.nav-item[data-view]').forEach(b => b.onclick = () => navigate(b.dataset.view));
function navigate(view) {
  // 'depression' is a shortcut: highlights its own nav item but renders the assess view
  // with the depression scale pre-selected.
  const renderView = (view === 'depression') ? 'assess' : view;
  if (view === 'depression') state.assess.scaleKey = 'depression';
  state.view = view;
  _saveAssessState();
  $$('.nav-item[data-view]').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  $$('.view').forEach(v => v.classList.add('hidden'));
  $('#view-' + renderView).classList.remove('hidden');
  if (renderView === 'dashboard') renderDashboard();
  if (renderView === 'patients') renderPatients();
  if (renderView === 'assess') renderAssess();
  if (renderView === 'analytics') renderAnalytics();
}

/* ===================================================================
   DASHBOARD
   =================================================================== */
async function renderDashboard() {
  const s = await call(window.api.stats.get());
  const root = $('#view-dashboard');
  const scaleRows = s.byScale.map(r => `<tr><td>${esc(scaleName(r.scale_key))}</td><td>${r.c}</td><td><b>${r.avg_ss ?? '—'}</b></td></tr>`).join('') ||
    `<tr><td colspan="3" class="empty">لا توجد نتائج بعد</td></tr>`;
  const recent = s.recent.map(r => `<tr><td>${esc(r.full_name)}</td><td>${esc(r.scale_name || '')}</td><td><b>${r.standard_score ?? '—'}</b></td><td>${fmtDate(r.created_at)}</td></tr>`).join('') ||
    `<tr><td colspan="4" class="empty">لا يوجد نشاط بعد</td></tr>`;
  root.innerHTML = `
    <div class="page-head"><div><h1 class="page-title">لوحة المعلومات</h1><p class="page-sub">نظرة عامة على نشاط العيادة</p></div>
      <button class="btn-primary" onclick="navigate('assess')">➕ تقييم جديد</button></div>
    <div class="cards">
      <div class="stat"><div class="ico">👤</div><div class="k">${s.patients}</div><div class="l">إجمالي المراجعين</div></div>
      <div class="stat"><div class="ico">🗂️</div><div class="k">${s.sessions}</div><div class="l">جلسات التقييم</div></div>
      <div class="stat"><div class="ico">📝</div><div class="k">${s.results}</div><div class="l">المقاييس المطبّقة</div></div>
      <div class="stat"><div class="ico">📈</div><div class="k">${s.byScale.length}</div><div class="l">أنواع مقاييس مستخدمة</div></div>
    </div>
    <div class="grid2">
      <div class="panel"><h3>متوسط الدرجات المعيارية حسب المقياس</h3>
        <table class="tbl"><thead><tr><th>المقياس</th><th>عدد التطبيقات</th><th>متوسط SS</th></tr></thead><tbody>${scaleRows}</tbody></table>
        <div class="chart-box" style="height:240px;margin-top:14px"><canvas id="dash-chart"></canvas></div>
      </div>
      <div class="panel"><h3>أحدث النتائج</h3>
        <table class="tbl"><thead><tr><th>المراجع</th><th>المقياس</th><th>SS</th><th>التاريخ</th></tr></thead><tbody>${recent}</tbody></table>
      </div>
    </div>`;
  drawBar('dash-chart', s.byScale.map(r => scaleName(r.scale_key)), s.byScale.map(r => r.avg_ss || 0), 'متوسط الدرجة المعيارية');
}

/* ===================================================================
   PATIENTS
   =================================================================== */
async function renderPatients(search = '') {
  const list = await call(window.api.patients.list(search));
  const root = $('#view-patients');
  const rows = list.map(p => `
    <tr>
      <td><b>${esc(p.full_name)}</b><div style="font-size:12px;color:#64748b">${esc(p.national_id || '')}</div></td>
      <td>${esc(p.gender || '—')}</td>
      <td>${fmtDate(p.dob)}</td>
      <td>${esc(p.diagnosis || '—')}</td>
      <td><span class="pill indigo">${p.sessions_count}</span></td>
      <td>${fmtDate(p.last_session)}</td>
      <td class="row-actions">
        <button class="btn-ghost btn-sm" onclick="openPatient(${p.id})">👁 ملف</button>
        <button class="btn-ghost btn-sm" onclick="patientForm(${p.id})">✏️</button>
        <button class="btn-danger btn-sm" onclick="deletePatient(${p.id})">🗑</button>
      </td>
    </tr>`).join('') || `<tr><td colspan="7"><div class="empty"><div class="big">👤</div>لا يوجد مراجعون بعد — أضف أول مراجع</div></td></tr>`;
  root.innerHTML = `
    <div class="page-head"><div><h1 class="page-title">المراجعون</h1><p class="page-sub">إدارة ملفات الحالات</p></div>
      <button class="btn-primary" onclick="patientForm()">➕ إضافة مراجع</button></div>
    <div class="panel">
      <div style="margin-bottom:14px"><input class="search" id="psearch" placeholder="🔎 بحث بالاسم أو رقم الهوية" value="${esc(search)}"></div>
      <table class="tbl"><thead><tr><th>الاسم</th><th>الجنس</th><th>الميلاد</th><th>التشخيص</th><th>الجلسات</th><th>آخر جلسة</th><th></th></tr></thead>
      <tbody>${rows}</tbody></table>
    </div>`;
  $('#psearch').addEventListener('input', e => { clearTimeout(renderPatients._t); renderPatients._t = setTimeout(() => renderPatients(e.target.value), 250); });
}

function modal(html) {
  const root = $('#modal-root');
  root.innerHTML = `<div class="modal-bg" id="mbg"><div class="modal">${html}</div></div>`;
  $('#mbg').addEventListener('mousedown', e => { if (e.target.id === 'mbg') closeModal(); });
}
function closeModal() { $('#modal-root').innerHTML = ''; }
window.closeModal = closeModal;

async function patientForm(id) {
  const p = id ? await call(window.api.patients.get(id)) : {};
  modal(`
    <h3>${id ? 'تعديل بيانات المراجع' : 'إضافة مراجع جديد'}</h3>
    <p class="sub" style="color:#b91c1c">\u26a0\ufe0f للأغراض التعليمية فقط — لا تُدخل بيانات شخصية حقيقية، استخدم بيانات وهمية.</p>
    <div class="modal-grid">
      <label class="field"><span>الاسم الكامل *</span><input id="f-name" value="${esc(p.full_name || '')}"></label>
      <label class="field"><span>رقم الهوية</span><input id="f-nid" value="${esc(p.national_id || '')}"></label>
      <label class="field"><span>الجنس</span><select id="f-gender">
        <option value="">—</option><option ${p.gender === 'ذكر' ? 'selected' : ''}>ذكر</option><option ${p.gender === 'أنثى' ? 'selected' : ''}>أنثى</option></select></label>
      <label class="field"><span>تاريخ الميلاد</span><input id="f-dob" type="date" value="${esc(p.dob || '')}"></label>
      <label class="field"><span>اسم ولي الأمر</span><input id="f-guardian" value="${esc(p.guardian_name || '')}"></label>
      <label class="field"><span>رقم التواصل</span><input id="f-contact" value="${esc(p.contact || '')}"></label>
      <label class="field" style="grid-column:1/3"><span>التشخيص / الفئة</span><input id="f-diag" value="${esc(p.diagnosis || '')}" placeholder="مثال: اضطراب طيف التوحد، تأخر نمائي..."></label>
      <label class="field" style="grid-column:1/3"><span>ملاحظات</span><textarea id="f-notes" rows="2">${esc(p.notes || '')}</textarea></label>
    </div>
    <div class="modal-actions">
      <button class="btn-primary" id="save-p">💾 حفظ</button>
      <button class="btn-ghost" onclick="closeModal()">إلغاء</button>
    </div>`);
  $('#save-p').onclick = async () => {
    const data = {
      full_name: $('#f-name').value.trim(), national_id: $('#f-nid').value.trim(),
      gender: $('#f-gender').value, dob: $('#f-dob').value, guardian_name: $('#f-guardian').value.trim(),
      contact: $('#f-contact').value.trim(), diagnosis: $('#f-diag').value.trim(), notes: $('#f-notes').value.trim(),
    };
    if (!data.full_name) return toast('الاسم مطلوب', 'bad');
    if (id) await call(window.api.patients.update(id, data)); else await call(window.api.patients.add(data));
    closeModal(); toast('تم الحفظ', 'ok'); renderPatients($('#psearch') ? $('#psearch').value : '');
  };
}
window.patientForm = patientForm;

async function deletePatient(id) {
  const p = await call(window.api.patients.get(id));
  modal(`<h3>حذف المراجع</h3><p class="sub">سيتم حذف <b>${esc(p.full_name)}</b> وكل جلساته ونتائجه نهائياً.</p>
    <div class="modal-actions"><button class="btn-danger" id="cd">نعم، احذف</button><button class="btn-ghost" onclick="closeModal()">إلغاء</button></div>`);
  $('#cd').onclick = async () => { await call(window.api.patients.remove(id)); closeModal(); toast('تم الحذف', 'ok'); renderPatients(); };
}
window.deletePatient = deletePatient;

async function openPatient(id) {
  const p = await call(window.api.patients.get(id));
  const sessions = await call(window.api.sessions.list(id));
  const results = await call(window.api.results.forPatient(id));
  window._lastResults = results; // used by editResult()
  const age = computeAge(p.dob, new Date().toISOString());
  const bySession = {};
  results.forEach(r => { (bySession[r.session_id] = bySession[r.session_id] || []).push(r); });
  const sessHtml = sessions.map(s => {
    const chips = (bySession[s.id] || []).map(r => {
      const sc = (r.standard_score != null) ? ` (SS ${r.standard_score})` : (r.raw_total != null ? ` (${r.raw_total})` : '');
      return `<button class="pill indigo" style="border:none;cursor:pointer;margin:2px" onclick="editResult(${r.id})" title="فتح للتعديل">${esc(scaleName(r.scale_key))}${sc} ✏️</button>`;
    }).join(' ') || '<span style="color:#94a3b8;font-size:12px">لا نتائج محفوظة</span>';
    return `<tr><td>${fmtDate(s.session_date)}</td><td>${chips}</td>
     <td class="row-actions"><button class="btn-ghost btn-sm" onclick="goAssess(${id},${s.id})">➕ مقياس</button></td></tr>`;
  }).join('') || `<tr><td colspan="3" class="empty">لا توجد جلسات</td></tr>`;
  modal(`
    <h3>${esc(p.full_name)}</h3>
    <p class="sub">${esc(p.diagnosis || 'بدون تشخيص محدد')}</p>
    <div class="detail-grid" style="margin-bottom:16px">
      <div><b>رقم الهوية</b>${esc(p.national_id || '—')}</div>
      <div><b>الجنس</b>${esc(p.gender || '—')}</div>
      <div><b>الميلاد</b>${fmtDate(p.dob)}</div>
      <div><b>العمر الحالي</b>${age.y != null ? age.y + ' سنة و ' + age.m + ' شهر' : '—'}</div>
      <div><b>ولي الأمر</b>${esc(p.guardian_name || '—')}</div>
      <div><b>التواصل</b>${esc(p.contact || '—')}</div>
    </div>
    <h3 style="font-size:15px">الجلسات والمقاييس المحفوظة</h3>
    <p class="legend-note" style="margin:-6px 0 8px">اضغط على أي مقياس محفوظ لإعادة فتحه بإجاباته للتعديل.</p>
    <table class="tbl"><thead><tr><th>التاريخ</th><th>المقاييس المحفوظة (اضغط للتعديل)</th><th></th></tr></thead><tbody>${sessHtml}</tbody></table>
    <div class="chart-box" style="height:240px;margin-top:14px"><canvas id="pat-progress"></canvas></div>
    <div class="modal-actions"><button class="btn-primary" onclick="goAssess(${id})">➕ جلسة تقييم جديدة</button><button class="btn-ghost" onclick="closeModal()">إغلاق</button></div>`);
  drawProgress('pat-progress', results);
}
window.openPatient = openPatient;
function goAssess(patientId, sessionId) { closeModal(); state.assess.patientId = patientId; state.assess.sessionId = sessionId || null; state.assess.restore = null; navigate('assess'); }
window.goAssess = goAssess;
window.navigate = navigate;

// Reopen a saved scale result with its answers restored, for editing.
function editResult(resultId) {
  const r = (window._lastResults || []).find(x => x.id === resultId);
  if (!r) return;
  closeModal();
  let items = [];
  try { items = JSON.parse(r.items_json || '[]'); } catch (e) { items = []; }
  state.assess.patientId = r.patient_id;
  state.assess.sessionId = r.session_id;
  state.assess.scaleKey = r.scale_key;
  state.assess.restore = { scaleKey: r.scale_key, items, ageCategory: r.age_category };
  navigate('assess');
}
window.editResult = editResult;

/* ===================================================================
   ASSESSMENT
   =================================================================== */
async function renderAssess() {
  const root = $('#view-assess');
  const patients = await call(window.api.patients.list(''));
  if (!patients.length) {
    root.innerHTML = `<div class="page-head"><h1 class="page-title">تقييم جديد</h1></div>
      <div class="panel empty"><div class="big">👤</div>أضف مراجعاً أولاً من صفحة "المراجعون" لتبدأ التقييم.
      <div style="margin-top:14px"><button class="btn-primary" onclick="navigate('patients')">الذهاب للمراجعين</button></div></div>`;
    return;
  }
  if (!state.assess.patientId) state.assess.patientId = patients[0].id;
  const patOpts = patients.map(p => `<option value="${p.id}" ${p.id === state.assess.patientId ? 'selected' : ''}>${esc(p.full_name)}</option>`).join('');
  const sessions = await call(window.api.sessions.list(state.assess.patientId));
  const sessOpts = sessions.map(s => `<option value="${s.id}" ${s.id === state.assess.sessionId ? 'selected' : ''}>${fmtDate(s.session_date)} — ${s.scales_count} مقياس</option>`).join('');
  const patient = patients.find(p => p.id === state.assess.patientId) || {};
  const ageY = patientAgeYears(patient);
  const over18 = isOverEighteen(patient);
  const ageBadge = ageY != null
    ? `<span class="pill ${over18 ? 'rose' : 'indigo'}">العمر: ${ageY} سنة${over18 ? ' — يتجاوز ١٨' : ''}</span>`
    : `<span class="pill gray">العمر: غير محدد (أضف تاريخ الميلاد)</span>`;

  const mkTab = s => {
    const locked = over18 && ADAPTIVE_RESTRICTED.includes(s.key);
    return `<button class="scale-tab ${s.key === state.assess.scaleKey ? 'active' : ''} ${locked ? 'locked' : ''}" data-scale="${s.key}">${locked ? '🔒 ' : ''}${s.icon} ${s.short}</button>`;
  };
  const adaptiveTabs = SCALES.filter(s => s.key !== 'depression').map(mkTab).join('');
  const depTab = SCALES.filter(s => s.key === 'depression').map(mkTab).join('');

  const blocked = over18 && ADAPTIVE_RESTRICTED.includes(state.assess.scaleKey);
  const contentHtml = blocked
    ? `<div class="panel empty"><div class="big">🔞</div>هذا المقياس من بطارية فينلاند للسلوك التكيفي، وهو مخصّص للأعمار حتى ١٨ سنة فقط.<br>عمر المراجع يتجاوز ١٨ سنة، لذا يُسمح فقط بتطبيق «مقياس بيك للاكتئاب».
        <div style="margin-top:14px"><button class="btn-primary" onclick="goDepression()">فتح مقياس الاكتئاب</button></div></div>`
    : `<div class="frame-wrap"><iframe id="a-frame" src="assessments/${state.assess.scaleKey}.html"></iframe></div>`;

  root.innerHTML = `
    <div class="page-head"><div><h1 class="page-title">تقييم جديد</h1><p class="page-sub">اختر المراجع والجلسة ثم طبّق المقاييس واحفظ النتائج</p></div>${ageBadge}</div>
    <div class="assess-bar">
      <div><label style="font-size:12px;color:#64748b">المراجع</label><br><select id="a-patient">${patOpts}</select></div>
      <div><label style="font-size:12px;color:#64748b">الجلسة</label><br><select id="a-session"><option value="">— اختر / جلسة جديدة —</option>${sessOpts}</select></div>
      <button class="btn-ghost btn-sm" id="a-newsession">➕ جلسة جديدة</button>
      <div class="grow"></div>
      <button class="btn-primary" id="a-save" ${blocked ? 'disabled style="opacity:.5;cursor:not-allowed"' : ''}>💾 حفظ نتيجة المقياس الحالي</button>
      <button class="btn-ghost btn-sm" id="a-export" ${blocked ? 'disabled style="opacity:.5;cursor:not-allowed"' : ''}>📄 تصدير ملف (Word/HTML)</button>
    </div>
    <div class="scale-group">
      <div class="scale-group-label">🧩 بطارية فينلاند للسلوك التكيفي <span style="color:#94a3b8;font-weight:600">(حتى ١٨ سنة)</span></div>
      <div class="scale-tabs">${adaptiveTabs}</div>
    </div>
    <div class="scale-group sep">
      <div class="scale-group-label">🧠 مقياس مستقل <span style="color:#94a3b8;font-weight:600">(منفصل — يشمل البالغين)</span></div>
      <div class="scale-tabs">${depTab}</div>
    </div>
    <div id="a-hint" class="hint" style="margin:12px 0 10px">تُحدَّد الفئة العمرية آلياً من تاريخ الميلاد. أكمل بنود المقياس ثم اضغط «حفظ نتيجة المقياس الحالي» — سيُحتسب ويُحفظ تلقائياً.</div>
    <div id="a-results" class="session-results-panel"></div>
    ${contentHtml}`;

  $('#a-patient').onchange = e => { state.assess.patientId = +e.target.value; state.assess.sessionId = null; state.assess.restore = null; renderAssess(); };
  $('#a-session').onchange = e => { state.assess.sessionId = e.target.value ? +e.target.value : null; state.assess.restore = null; renderAssess(); };
  $('#a-newsession').onclick = async () => {
    const sid = await call(window.api.sessions.create(state.assess.patientId, state.user, new Date().toISOString().slice(0, 10)));
    state.assess.sessionId = sid; toast('تم إنشاء جلسة جديدة', 'ok'); renderAssess();
  };
  $$('.scale-tab').forEach(b => b.onclick = () => { state.assess.scaleKey = b.dataset.scale; state.assess.restore = null; renderAssess(); });
  const frameEl = $('#a-frame');
  if (frameEl) frameEl.addEventListener('load', async () => {
    await prefillFrame();
    let restore = state.assess.restore;
    if (!restore && state.assess.sessionId) {
      try {
        const rs = await call(window.api.results.forSession(state.assess.sessionId));
        const saved = rs.find(r => r.scale_key === state.assess.scaleKey);
        if (saved) { let items = []; try { items = JSON.parse(saved.items_json || '[]'); } catch (e) {} restore = { scaleKey: saved.scale_key, items, ageCategory: saved.age_category }; }
      } catch (e) {}
    }
    if (restore && restore.scaleKey === state.assess.scaleKey) {
      await restoreFormState(frameEl, restore);
      state.assess.restore = null;
      const _h = $('#a-hint'); if (_h) _h.textContent = 'تم تحميل إجابات هذا المقياس المحفوظة لهذه الجلسة. عدّل ثم اضغط «حفظ نتيجة المقياس الحالي» لتحديث السجل.';
    }
  });
  const saveBtn = $('#a-save'); if (saveBtn && !blocked) saveBtn.onclick = saveCurrentScale;
  const expBtn = $('#a-export'); if (expBtn && !blocked) expBtn.onclick = exportCurrentScale;

  if (state.assess.sessionId) renderSessionResults();
}

// Restore a previously saved scale (all item answers + age category) into the
// loaded form so the psychologist can review/edit and re-save.
async function restoreFormState(fr, restore) {
  try {
    const doc = fr.contentDocument, win = fr.contentWindow;
    if (!doc) return;
    // 1) age category first — some forms re-render their item rows on age change
    if (restore.ageCategory) {
      const a = doc.getElementById('case-age');
      if (a) { a.value = restore.ageCategory; a.dispatchEvent(new Event('change', { bubbles: true })); }
    }
    await new Promise(r => setTimeout(r, 300)); // allow any re-render to finish
    // 2) restore each item answer in the same order they were collected
    const sels = [...doc.querySelectorAll('select')].filter(s => s.id !== 'case-age');
    (restore.items || []).forEach(it => {
      const el = sels[it.i];
      if (el) { el.value = it.v; el.dispatchEvent(new Event('change', { bubbles: true })); }
    });
    // 3) compute results
    autoCalculate(fr, restore.scaleKey);
  } catch (e) { /* best-effort restore */ }
}

async function prefillFrame() {
  try {
    const fr = $('#a-frame'); if (!fr) return;
    const doc = fr.contentDocument; if (!doc) return;
    const p = await call(window.api.patients.get(state.assess.patientId));
    const set = (id, v) => { const e = doc.getElementById(id); if (e && v) { e.value = v; e.dispatchEvent(new Event('change', { bubbles: true })); e.dispatchEvent(new Event('input', { bubbles: true })); } };
    set('examinee-name', p.full_name); set('patientName', p.full_name);
    set('examinee-dob', p.dob);
    set('examiner-name', state.user); set('examinerName', state.user);
    const today = new Date().toISOString().slice(0, 10);
    set('assessment-date', today); set('examDate', today);
    const _years = computeAge(p.dob, today).y;
    const _cat = ageCategoryFor(state.assess.scaleKey, _years);
    if (_cat) { const _ac = doc.getElementById('case-age'); if (_ac) { _ac.value = _cat; _ac.dispatchEvent(new Event('change', { bubbles: true })); } }

    // Final report: auto-fill the raw scores from the scales already saved in this session
    if (state.assess.scaleKey === 'final_report' && state.assess.sessionId) {
      try {
        const win = fr.contentWindow;
        const rs = await call(window.api.results.forSession(state.assess.sessionId));
        const by = {}; rs.forEach(r => { by[r.scale_key] = r; });
        const setN = (id, v) => { const el = doc.getElementById(id); if (el && v != null && v !== '') { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); } };
        setN('rawCom', by.communication && by.communication.raw_total);
        setN('rawLife', by.daily_living && by.daily_living.raw_total);
        setN('rawMot', by.motor && by.motor.raw_total);
        setN('rawSoc', by.socialization && by.socialization.raw_total);
        const malEl = doc.getElementById('malApplied');
        if (malEl) { malEl.value = by.maladaptive ? 'yes' : 'no'; malEl.dispatchEvent(new Event('change', { bubbles: true })); }
        if (by.maladaptive) setN('malRaw', by.maladaptive.raw_total);
        const _yrs = patientAgeYears(p);
        if (_yrs != null) setN('ageYears', _yrs);
        if (typeof win.generateProReport === 'function') { try { win.generateProReport(); } catch (e) {} }
      } catch (e) { /* no saved scales yet */ }
    }
  } catch (e) { /* cross-origin or not loaded yet */ }
}

/* ---- harvesters: read computed results out of each form ---- */
function gv(doc, id) { const e = doc.getElementById(id); if (!e) return ''; if ('value' in e && e.tagName !== 'DIV' && e.tagName !== 'SPAN') return e.value || ''; return (e.innerText || '').trim(); }
function num(x) { const n = parseFloat(String(x).replace(/[^\d.\-]/g, '')); return isNaN(n) ? null : n; }
function collectItems(doc) {
  return $$('select', doc).filter(s => s.id !== 'case-age' && !s.closest('#a-patient,#a-session'))
    .map((s, i) => ({ i, v: s.value }));
}

function harvest(key, fr) {
  const doc = fr.contentDocument, win = fr.contentWindow;
  const header = {
    name: gv(doc, 'examinee-name') || gv(doc, 'patientName'),
    dob: gv(doc, 'examinee-dob'),
    assessment_date: gv(doc, 'assessment-date') || gv(doc, 'examDate'),
    examiner: gv(doc, 'examiner-name') || gv(doc, 'examinerName'),
    age_category: gv(doc, 'case-age'),
    notes: gv(doc, 'clinical-initial-notes') || gv(doc, 'clinical-notes'),
  };
  const age = computeAge(header.dob, header.assessment_date);
  const base = {
    scale_key: key, scale_name: scaleName(key), age_category: header.age_category,
    chrono_age_years: age.y, chrono_age_months: age.m,
    items_json: collectItems(doc), result_json: { header },
  };

  if (['communication', 'daily_living', 'socialization'].includes(key)) {
    const s = win.finalCalculatedStats;
    if (!s || !s.total) return { error: 'لم يتم احتساب النتيجة بعد. اختر الفئة العمرية وأكمل بنود المقياس.' };
    base.result_json.stats = s;
    return Object.assign(base, {
      raw_total: num(s.total.raw), standard_score: num(s.total.ss), stanine: num(s.total.st),
      age_equivalent: s.total.ae || null, level_label: ssLabel(num(s.total.ss)),
    });
  }
  if (key === 'motor') {
    const raw = num(gv(doc, 'total-raw')), ss = num(gv(doc, 'total-ss'));
    if (!raw && !ss) return { error: 'اضغط «اعتماد وحساب نتائج المهارات الحركية» داخل النموذج أولاً.' };
    base.result_json.motor = {
      gross: { raw: gv(doc, 'gross-raw'), ss: gv(doc, 'gross-ss'), st: gv(doc, 'gross-st'), ae: gv(doc, 'gross-ae') },
      fine: { raw: gv(doc, 'fine-raw'), ss: gv(doc, 'fine-ss'), st: gv(doc, 'fine-st'), ae: gv(doc, 'fine-ae') },
    };
    return Object.assign(base, { raw_total: raw, standard_score: ss, stanine: num(gv(doc, 'total-st')), age_equivalent: gv(doc, 'total-ae'), level_label: ssLabel(ss) });
  }
  if (key === 'depression') {
    const score = num(gv(doc, 'repScore'));
    if (score == null) return { error: 'اضغط زر احتساب النتيجة داخل نموذج بيك أولاً.' };
    const cls = gv(doc, 'repClass');
    base.result_json.beck = { classification: cls, interpretation: gv(doc, 'repInterpretation') };
    return Object.assign(base, { raw_total: score, standard_score: null, stanine: null, level_label: cls });
  }
  if (key === 'maladaptive') {
    const items = collectItems(doc);
    const total = items.reduce((a, b) => a + (num(b.v) || 0), 0);
    const level = total > 10 ? 'مرتفع (يتطلب تدخل عاجل)' : (total > 5 ? 'متوسط' : 'منخفض');
    base.result_json.maladaptive = { total, level };
    return Object.assign(base, { raw_total: total, standard_score: null, stanine: null, level_label: level });
  }
  return { error: 'هذا المقياس لا يُحفظ كنتيجة منفصلة.' };
}
function ssLabel(ss) {
  if (ss == null) return null;
  if (ss >= 130) return 'مرتفع جداً'; if (ss >= 115) return 'فوق المتوسط'; if (ss >= 85) return 'ضمن المتوسط';
  if (ss >= 70) return 'منخفض / حدّي'; return 'منخفض جداً (عجز)';
}

// Run the form's own "Step 2 / calculate" routine before harvesting, so the
// psychologist doesn't have to remember to press it. Each scale uses a different
// trigger (a button with onclick=calculate..., or the Beck form's submit).
function autoCalculate(fr, key) {
  try {
    const doc = fr.contentDocument;
    if (!doc) return;
    if (key === 'depression') {
      const form = doc.getElementById('beckForm');
      if (form) {
        if (typeof form.requestSubmit === 'function') form.requestSubmit();
        else { const b = form.querySelector('button[type="submit"], button'); if (b) b.click(); }
      }
      return;
    }
    // communication / daily_living / socialization / motor / maladaptive
    const btns = [...doc.querySelectorAll('button')];
    const b = btns.find(x => /calculat/i.test(x.getAttribute('onclick') || ''));
    if (b) b.click();
  } catch (e) { /* ignore — harvest will surface a clear message if needed */ }
}

async function saveCurrentScale() {
  const key = state.assess.scaleKey;
  const fr = $('#a-frame');
  if (key === 'final_report') return saveFinalReport(fr);

  const saveBtn = $('#a-save');
  const _setBtnLoading = () => {
    if (saveBtn) { saveBtn.disabled = true; saveBtn.innerHTML = '<span class="btn-spinner"></span>جاري الحساب والحفظ...'; }
  };
  const _resetBtn = () => {
    if (saveBtn) { saveBtn.disabled = false; saveBtn.innerHTML = '💾 حفظ نتيجة المقياس الحالي'; }
  };

  _setBtnLoading();

  try {
    if (ADAPTIVE_RESTRICTED.includes(key)) {
      const _p = await call(window.api.patients.get(state.assess.patientId));
      if (isOverEighteen(_p)) {
        _resetBtn();
        return toast('هذا المقياس غير مسموح لمن تجاوز ١٨ سنة — استخدم مقياس الاكتئاب فقط.', 'bad');
      }
    }

    if (!state.assess.sessionId) {
      state.assess.sessionId = await call(window.api.sessions.create(state.assess.patientId, state.user, new Date().toISOString().slice(0, 10)));
      _saveAssessState();
    }

    autoCalculate(fr, key);
    let h;
    try { h = harvest(key, fr); } catch (e) { _resetBtn(); return toast('تعذّر قراءة النموذج: ' + e.message, 'bad'); }
    if (h.error) { _resetBtn(); return toast(h.error, 'bad'); }

    h.session_id = state.assess.sessionId;
    h.patient_id = state.assess.patientId;

    await call(window.api.results.save(h));

    _backupResult(state.assess.sessionId, h);

    let scoreMsg = '';
    if (h.standard_score != null) scoreMsg = ` — الدرجة المعيارية: ${h.standard_score}`;
    else if (h.raw_total != null) scoreMsg = ` — الدرجة الخام: ${h.raw_total}`;
    if (h.level_label) scoreMsg += ` (${h.level_label})`;

    _resetBtn();
    toast(`✅ تم حفظ «${scaleName(key)}»${scoreMsg}`, 'ok');

    await renderSessionResults();

    const sel = $('#a-session');
    if (sel) {
      const sessions = await call(window.api.sessions.list(state.assess.patientId));
      const newOpts = sessions.map(s => `<option value="${s.id}" ${s.id === state.assess.sessionId ? 'selected' : ''}>${fmtDate(s.session_date)} — ${s.scales_count} مقياس</option>`).join('');
      sel.innerHTML = `<option value="">— اختر / جلسة جديدة —</option>${newOpts}`;
    }
  } catch (e) {
    _resetBtn();
    toast('فشل الحفظ: ' + (e.message || 'خطأ غير متوقع'), 'bad');
  }
}

async function renderSessionResults() {
  const el = $('#a-results');
  if (!el) return;
  const sid = state.assess.sessionId;
  if (!sid) { el.innerHTML = ''; return; }

  let serverResults = [];
  try { serverResults = await call(window.api.results.forSession(sid)); } catch(e) {}

  const backup = _getBackup(sid);
  const allKeys = [...new Set([...serverResults.map(r => r.scale_key), ...Object.keys(backup)])];

  if (!allKeys.length) { el.innerHTML = ''; return; }

  const rows = allKeys.map(k => {
    const srv = serverResults.find(r => r.scale_key === k);
    const bk = backup[k];
    const r = srv || bk;
    const fromServer = !!srv;

    let scoreHtml;
    if (r.standard_score != null) scoreHtml = `<strong style="color:#4f46e5">${r.standard_score}</strong> <span style="color:#94a3b8;font-size:11px">معياري</span>`;
    else if (r.raw_total != null) scoreHtml = `<strong>${r.raw_total}</strong> <span style="color:#94a3b8;font-size:11px">خام</span>`;
    else scoreHtml = '—';

    const levelHtml = r.level_label || r.age_equivalent
      ? `<span class="pill ${r.level_label && r.level_label.includes('عجز') ? 'rose' : r.level_label && r.level_label.includes('مرتفع') ? 'green' : 'gray'}">${esc(r.level_label || r.age_equivalent || '')}</span>`
      : '—';

    const statusHtml = fromServer
      ? `<span class="pill green">✓ محفوظ على الخادم</span>`
      : `<span class="pill amber">⚠ نسخة احتياطية محلية</span>`;

    return `<tr>
      <td style="font-weight:600">${esc(scaleName(k))}</td>
      <td style="text-align:center">${scoreHtml}</td>
      <td>${levelHtml}</td>
      <td>${statusHtml}</td>
    </tr>`;
  }).join('');

  el.innerHTML = `
    <div class="results-panel-head">
      📋 نتائج الجلسة الحالية
      <span style="color:#64748b;font-size:12px;font-weight:500;margin-right:8px">${allKeys.length} مقياس محفوظ</span>
    </div>
    <table class="tbl results-tbl">
      <thead><tr>
        <th>المقياس</th><th style="text-align:center">الدرجة</th><th>المستوى / العمر المكافئ</th><th>الحالة</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
}

async function saveFinalReport(fr) {
  try {
    if (!state.assess.sessionId) state.assess.sessionId = await call(window.api.sessions.create(state.assess.patientId, state.user, new Date().toISOString().slice(0, 10)));
    const doc = fr.contentDocument;
    const out = doc.getElementById('output');
    const html = out ? out.innerHTML : doc.body.innerHTML;
    const text = out ? out.innerText : '';
    await call(window.api.report.save(state.assess.sessionId, state.assess.patientId, html, text));
    toast('تم حفظ التقرير النهائي للجلسة', 'ok');
  } catch (e) { toast('تعذّر حفظ التقرير: ' + e.message, 'bad'); }
}

/* ===================================================================
   ANALYTICS
   =================================================================== */
let _charts = {};
function destroyChart(id) { if (_charts[id]) { _charts[id].destroy(); delete _charts[id]; } }
function drawBar(id, labels, data, label) {
  const el = document.getElementById(id); if (!el || !window.Chart) return; destroyChart(id);
  _charts[id] = new Chart(el, { type: 'bar', data: { labels, datasets: [{ label, data, backgroundColor: '#4f46e5', borderRadius: 6 }] },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true } } } });
}
function drawProgress(id, results) {
  const el = document.getElementById(id); if (!el || !window.Chart) return; destroyChart(id);
  const adaptive = ['communication', 'daily_living', 'socialization', 'motor'];
  const dates = [...new Set(results.filter(r => r.standard_score != null).map(r => r.session_date))].sort();
  if (!dates.length) { el.parentElement.innerHTML = '<div class="empty" style="padding:20px">لا توجد درجات معيارية لرسم التطور بعد</div>'; return; }
  const palette = { communication: '#4f46e5', daily_living: '#0d9488', socialization: '#d97706', motor: '#9333ea' };
  const datasets = adaptive.map(k => {
    const pts = dates.map(d => { const r = results.find(x => x.scale_key === k && x.session_date === d); return r ? r.standard_score : null; });
    if (pts.every(p => p == null)) return null;
    return { label: scaleName(k), data: pts, borderColor: palette[k], backgroundColor: palette[k], tension: .3, spanGaps: true };
  }).filter(Boolean);
  _charts[id] = new Chart(el, { type: 'line', data: { labels: dates.map(fmtDate), datasets },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom' } }, scales: { y: { suggestedMin: 40, suggestedMax: 140 } } } });
}
function drawRadar(id, labels, data) {
  const el = document.getElementById(id); if (!el || !window.Chart) return; destroyChart(id);
  _charts[id] = new Chart(el, { type: 'radar', data: { labels, datasets: [{ label: 'الدرجة المعيارية', data, borderColor: '#4f46e5', backgroundColor: 'rgba(79,70,229,.18)' }] },
    options: { responsive: true, maintainAspectRatio: false, scales: { r: { suggestedMin: 40, suggestedMax: 140 } } } });
}

async function renderAnalytics() {
  const root = $('#view-analytics');
  const patients = await call(window.api.patients.list(''));
  const stats = await call(window.api.stats.get());
  const patOpts = patients.map(p => `<option value="${p.id}">${esc(p.full_name)}</option>`).join('');
  root.innerHTML = `
    <div class="page-head"><div><h1 class="page-title">التحليلات والرؤى</h1><p class="page-sub">تطور الحالة، الملف النمائي، وإحصاءات العيادة</p></div></div>
    <div class="grid2">
      <div class="panel"><h3>📈 تطور الحالة عبر الجلسات</h3>
        <select id="an-patient" class="search" style="width:100%;margin-bottom:10px"><option value="">— اختر مراجعاً —</option>${patOpts}</select>
        <div class="chart-box"><canvas id="an-progress"></canvas></div>
        <div class="legend-note">يعرض الدرجة المعيارية (SS) لكل مجال تكيّفي عبر تواريخ الجلسات. المتوسط الطبيعي ١٠٠ (±١٥).</div>
      </div>
      <div class="panel"><h3>🧭 الملف النمائي (آخر جلسة)</h3>
        <div class="chart-box"><canvas id="an-radar"></canvas></div>
        <div id="an-radar-note" class="legend-note">اختر مراجعاً لعرض ملفه النمائي.</div>
      </div>
    </div>
    <div class="grid2">
      <div class="panel"><h3>📊 إحصاءات العيادة — متوسط الدرجات حسب المقياس</h3><div class="chart-box"><canvas id="an-caseload"></canvas></div></div>
      <div class="panel"><h3>👥 توزيع المراجعين حسب الجنس</h3><div class="chart-box"><canvas id="an-gender"></canvas></div></div>
    </div>
    <div class="panel"><h3>📝 ملخص سريري تلقائي</h3><div id="an-summary" class="empty">اختر مراجعاً أعلاه لتوليد ملخص سريري تلقائي من نتائجه.</div></div>`;

  drawBar('an-caseload', stats.byScale.map(r => scaleName(r.scale_key)), stats.byScale.map(r => r.avg_ss || 0), 'متوسط SS');
  drawPie('an-gender', stats.genderDist.map(g => g.gender), stats.genderDist.map(g => g.c));

  $('#an-patient').onchange = async e => {
    const id = +e.target.value; if (!id) return;
    const results = await call(window.api.results.forPatient(id));
    drawProgress('an-progress', results);
    // radar = latest session adaptive scores
    const adaptive = ['communication', 'daily_living', 'socialization', 'motor'];
    const latestDate = results.filter(r => r.standard_score != null).map(r => r.session_date).sort().pop();
    const radarData = adaptive.map(k => { const r = results.filter(x => x.scale_key === k && x.session_date === latestDate).pop(); return r ? r.standard_score : 0; });
    if (latestDate) { drawRadar('an-radar', adaptive.map(scaleName), radarData); $('#an-radar-note').textContent = 'بيانات جلسة: ' + fmtDate(latestDate); }
    $('#an-summary').innerHTML = buildSummary(results);
  };
}
function drawPie(id, labels, data) {
  const el = document.getElementById(id); if (!el || !window.Chart) return; destroyChart(id);
  _charts[id] = new Chart(el, { type: 'doughnut', data: { labels, datasets: [{ data, backgroundColor: ['#4f46e5', '#0d9488', '#d97706', '#94a3b8'] }] },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom' } } } });
}

/* ---- auto-generated clinical summary ---- */
function buildSummary(results) {
  if (!results.length) return '<div class="empty">لا توجد نتائج لهذا المراجع.</div>';
  const latestDate = results.map(r => r.session_date).sort().pop();
  const latest = results.filter(r => r.session_date === latestDate);
  let html = `<p style="line-height:2">استناداً إلى آخر جلسة بتاريخ <b>${fmtDate(latestDate)}</b>، أظهرت نتائج المراجع ما يلي:</p><ul style="line-height:2.1">`;
  latest.forEach(r => {
    if (r.standard_score != null) {
      html += `<li><b>${esc(scaleName(r.scale_key))}:</b> درجة معيارية ${r.standard_score} (${esc(r.level_label || ssLabel(r.standard_score))})${r.age_equivalent ? '، العمر المكافئ ' + esc(r.age_equivalent) : ''}.</li>`;
    } else if (r.scale_key === 'depression') {
      html += `<li><b>مقياس بيك للاكتئاب:</b> الدرجة ${r.raw_total} — ${esc(r.level_label || '')}.</li>`;
    } else if (r.scale_key === 'maladaptive') {
      html += `<li><b>السلوك غير التكيفي:</b> الدرجة ${r.raw_total} — مستوى ${esc(r.level_label || '')}.</li>`;
    }
  });
  html += '</ul>';
  const adaptive = latest.filter(r => r.standard_score != null);
  if (adaptive.length) {
    const avg = Math.round(adaptive.reduce((a, b) => a + b.standard_score, 0) / adaptive.length);
    let band = avg >= 85 ? 'ضمن النطاق الطبيعي للسلوك التكيفي العام' : avg >= 70 ? 'في النطاق الحدّي ويستدعي متابعة' : 'يشير إلى عجز تكيفي ملحوظ يستدعي خطة تدخل فردية';
    html += `<p style="line-height:2">متوسط الأداء التكيفي العام يبلغ تقريباً <b>${avg}</b>، وهو ${band}.</p>`;
  }
  html += `<p class="legend-note">هذا الملخص مولّد آلياً كمسودة للأخصائي ولا يُغني عن الحكم الإكلينيكي.</p>`;
  return html;
}

/* ---- boot ---- */
bootAuth();
