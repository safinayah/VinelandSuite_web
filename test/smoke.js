'use strict';
/*
 * Smoke test — boots the real server and exercises the core API end-to-end.
 * Run with:  npm test
 * Exits 0 (all checks passed) or 1 (a check failed).  Educational project.
 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');

const PORT = 4555;
const base = `http://127.0.0.1:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vsmoke-'));
const env = { ...process.env, PORT: String(PORT), DB_KEY: 'smoke-db-key', JWT_SECRET: 'smoke-jwt-secret', DATA_DIR: dataDir, NODE_ENV: 'test' };

let srv, cookie = '', failed = false;
function cleanup(code) { try { srv && srv.kill(); } catch (_) {} process.exit(code); }
function fail(m) { failed = true; console.error('  ✗ FAIL:', m); }
function ok(m) { console.log('  ✓', m); }
function check(cond, m) { cond ? ok(m) : fail(m); }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function req(method, p, body) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  const r = await fetch(base + p, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie');
  if (sc) cookie = sc.split(';')[0];
  let data = null; try { data = await r.json(); } catch (_) {}
  return { status: r.status, data };
}

(async () => {
  console.log('Starting server for smoke test...');
  srv = spawn('node', [path.join(__dirname, '..', 'server.js')], { env, stdio: 'inherit' });

  let up = false;
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(base + '/healthz'); if (r.ok) { up = true; break; } } catch (_) {}
    await wait(250);
  }
  check(up, 'server boots and answers /healthz');
  if (!up) return cleanup(1);

  let r;
  r = await req('GET', '/'); check(r.status === 200, 'home page (index.html) served');
  r = await req('GET', '/assessments/communication.html'); check(r.status === 200, 'assessment form served');
  r = await req('GET', '/api/patients'); check(r.status === 401, 'protected route rejects unauthenticated request (401)');

  const uname = 'smoke_' + Date.now();
  r = await req('POST', '/api/auth/register', { username: uname, password: 'password123' });
  check(r.status === 200 && r.data && r.data.username === uname, 'register new account');

  r = await req('GET', '/api/auth/me'); check(r.status === 200 && r.data.username === uname, 'session cookie authenticates (/me)');

  r = await req('POST', '/api/patients', { full_name: 'طفل تجريبي', gender: 'ذكر', dob: '2019-05-01', diagnosis: 'تجريبي' });
  const pid = r.data; check(r.status === 200 && pid, 'add patient');

  r = await req('POST', '/api/sessions', { patientId: pid, examiner: 'tester', sessionDate: '2026-06-19' });
  const sid = r.data; check(r.status === 200 && sid, 'create assessment session');

  r = await req('POST', '/api/results', { session_id: sid, patient_id: pid, scale_key: 'communication', scale_name: 'التواصل', raw_total: 88, standard_score: 96, stanine: 5, items_json: [{ i: 0, v: '2' }] });
  check(r.status === 200, 'save scale result');

  r = await req('GET', '/api/results?sessionId=' + sid);
  check(r.status === 200 && Array.isArray(r.data) && r.data.length === 1, 'read results for session');

  r = await req('GET', '/api/stats');
  check(r.status === 200 && r.data.patients === 1 && r.data.results === 1, 'stats reflect saved data');

  r = await req('POST', '/api/auth/logout'); check(r.status === 200, 'logout');
  r = await req('GET', '/api/auth/me'); check(r.status === 401, 'session ends after logout (401)');

  console.log(failed ? '\nSMOKE TEST FAILED ✗' : '\nSMOKE TEST PASSED ✅');
  cleanup(failed ? 1 : 0);
})().catch((e) => { fail(e.message); cleanup(1); });
