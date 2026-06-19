'use strict';
/*
 * FULL SANITY TEST — boots the real server and verifies every feature:
 *   • server + health
 *   • all front-end screens present in the SPA (login, dashboard, patients, assess, analytics)
 *   • all 7 assessment forms served
 *   • full auth lifecycle (register, duplicate block, login, wrong password, me, logout)
 *   • patient CRUD, sessions, scale results (+ dedupe), reports, stats
 *   • multi-user data isolation
 * Run with:  npm run sanity      Exits 0 (all pass) or 1 (any fail).
 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');

const PORT = 4777;
const base = `http://127.0.0.1:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vsanity-'));
const env = { ...process.env, PORT: String(PORT), DB_KEY: 'sanity-db-key', JWT_SECRET: 'sanity-jwt', DATA_DIR: dataDir, NODE_ENV: 'test' };

let srv, failed = 0, passed = 0;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function pass(m) { passed++; console.log('  ✓', m); }
function fail(m) { failed++; console.error('  ✗ FAIL:', m); }
function check(cond, m) { cond ? pass(m) : fail(m); }
function cleanup(code) { try { srv && srv.kill(); } catch (_) {} process.exit(code); }

// per-jar cookie support (for multi-user isolation)
async function req(method, p, body, jar) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (jar && jar.cookie) headers.Cookie = jar.cookie;
  const r = await fetch(base + p, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie');
  if (sc && jar) jar.cookie = sc.split(';')[0];
  let data = null, text = ''; try { text = await r.text(); data = JSON.parse(text); } catch (_) {}
  return { status: r.status, data, text };
}
async function getText(p) { const r = await fetch(base + p); return { status: r.status, text: await r.text() }; }

(async () => {
  srv = spawn('node', [path.join(__dirname, '..', 'server.js')], { env, stdio: 'inherit' });

  // 1) boot
  let up = false;
  for (let i = 0; i < 40; i++) { try { const r = await fetch(base + '/healthz'); if (r.ok) { up = true; break; } } catch (_) {} await wait(250); }
  check(up, 'server boots and /healthz returns ok');
  if (!up) return cleanup(1);

  // 2) SPA shell contains all screens + auth (this proves it is not "one screen")
  const home = await getText('/');
  check(home.status === 200, 'home page served (200)');
  const need = [
    ['id="auth-screen"', 'login/register screen'],
    ['id="to-register"', 'create-account link'],
    ['id="register-box"', 'registration form'],
    ['data-view="dashboard"', 'dashboard screen'],
    ['data-view="patients"', 'patients screen'],
    ['data-view="assess"', 'assessment screen'],
    ['data-view="analytics"', 'analytics screen'],
  ];
  need.forEach(([s, label]) => check(home.text.includes(s), `index.html contains ${label}`));

  // 3) front-end logic + assets
  const appjs = await getText('/app.js');
  check(appjs.status === 200, 'app.js served');
  ['renderDashboard', 'renderPatients', 'renderAssess', 'renderAnalytics', 'buildSummary']
    .forEach((fn) => check(appjs.text.includes(fn), `app.js defines ${fn}()`));
  check((await getText('/styles.css')).status === 200, 'styles.css served');
  check((await getText('/lib/chart.umd.min.js')).status === 200, 'chart.js library served');

  // 4) all 7 assessment forms
  for (const key of ['communication', 'daily_living', 'socialization', 'motor', 'maladaptive', 'depression', 'final_report']) {
    check((await getText('/assessments/' + key + '.html')).status === 200, `assessment form served: ${key}`);
  }

  // 5) auth lifecycle (user A)
  const A = {};
  check((await req('GET', '/api/patients', undefined, A)).status === 401, 'protected route blocks unauthenticated (401)');
  const ua = 'docA_' + Date.now();
  check((await req('POST', '/api/auth/register', { username: ua, password: 'password123' }, A)).status === 200, 'register user A');
  check((await req('POST', '/api/auth/register', { username: ua, password: 'password123' }, A)).status === 400, 'duplicate username rejected');
  check((await req('GET', '/api/auth/me', undefined, A)).data.username === ua, 'session works (/me)');

  // 6) patient CRUD
  let r = await req('POST', '/api/patients', { full_name: 'طفل أ', gender: 'ذكر', dob: '2019-05-01', diagnosis: 'تجريبي' }, A);
  const pid = r.data; check(r.status === 200 && pid, 'add patient');
  check((await req('GET', '/api/patients', undefined, A)).data.length === 1, 'list shows 1 patient');
  check((await req('GET', '/api/patients/' + pid, undefined, A)).data.full_name === 'طفل أ', 'get patient by id');
  await req('PUT', '/api/patients/' + pid, { full_name: 'طفل أ معدّل', gender: 'ذكر', dob: '2019-05-01' }, A);
  check((await req('GET', '/api/patients/' + pid, undefined, A)).data.full_name === 'طفل أ معدّل', 'update patient');

  // 7) sessions
  r = await req('POST', '/api/sessions', { patientId: pid, examiner: ua, sessionDate: '2026-06-19' }, A);
  const sid = r.data; check(r.status === 200 && sid, 'create session');
  check((await req('GET', '/api/sessions?patientId=' + pid, undefined, A)).data.length === 1, 'list sessions');

  // 8) results + dedupe
  await req('POST', '/api/results', { session_id: sid, patient_id: pid, scale_key: 'communication', scale_name: 'التواصل', raw_total: 88, standard_score: 96, items_json: [{ i: 0, v: '2' }] }, A);
  await req('POST', '/api/results', { session_id: sid, patient_id: pid, scale_key: 'communication', scale_name: 'التواصل', raw_total: 90, standard_score: 98 }, A); // replace
  await req('POST', '/api/results', { session_id: sid, patient_id: pid, scale_key: 'motor', scale_name: 'الحركية', raw_total: 40, standard_score: 82 }, A);
  const forS = await req('GET', '/api/results?sessionId=' + sid, undefined, A);
  check(forS.data.length === 2, 'results saved with dedupe (communication replaced, 2 total)');
  const comm = forS.data.find((x) => x.scale_key === 'communication');
  check(comm && comm.standard_score === 98, 'duplicate scale was replaced (SS=98)');
  const forP = await req('GET', '/api/results?patientId=' + pid, undefined, A);
  check(forP.data.length === 2 && forP.data[0].session_date, 'results-for-patient include session_date');

  // 9) final report
  check((await req('POST', '/api/report', { sessionId: sid, patientId: pid, html: '<b>تقرير</b>', text: 'تقرير' }, A)).status === 200, 'save final report');
  check((await req('GET', '/api/report?sessionId=' + sid, undefined, A)).data.report_html.includes('تقرير'), 'read final report');

  // 10) stats
  const stats = (await req('GET', '/api/stats', undefined, A)).data;
  check(stats.patients === 1 && stats.results === 2, 'stats counts correct');
  check(stats.byScale.some((s) => s.scale_key === 'communication') && stats.byScale.some((s) => s.scale_key === 'motor'), 'stats per-scale present');

  // 11) multi-user isolation (user B must NOT see user A's data)
  const B = {};
  await req('POST', '/api/auth/register', { username: 'docB_' + Date.now(), password: 'password123' }, B);
  check((await req('GET', '/api/patients', undefined, B)).data.length === 0, 'user B cannot see user A patients (isolation)');
  check((await req('GET', '/api/stats', undefined, B)).data.patients === 0, 'user B stats isolated');

  // 12) wrong password + logout
  check((await req('POST', '/api/auth/login', { username: ua, password: 'WRONG' }, {}).then((x) => x.status)) === 401, 'wrong password rejected (401)');
  check((await req('POST', '/api/auth/logout', undefined, A)).status === 200, 'logout');
  check((await req('GET', '/api/auth/me', undefined, A)).status === 401, 'session ends after logout');

  // 13) delete (re-login A first)
  await req('POST', '/api/auth/login', { username: ua, password: 'password123' }, A);
  check((await req('DELETE', '/api/patients/' + pid, undefined, A)).status === 200, 'delete patient');
  check((await req('GET', '/api/patients', undefined, A)).data.length === 0, 'patient removed after delete');

  console.log(`\n${failed === 0 ? '✅ SANITY PASSED' : '❌ SANITY FAILED'} — ${passed} passed, ${failed} failed`);
  cleanup(failed === 0 ? 0 : 1);
})().catch((e) => { fail(e.message); cleanup(1); });
