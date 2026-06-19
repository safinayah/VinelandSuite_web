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
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const { WebDB } = require('./webdb');

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'dev-insecure-secret-change-me';
const COOKIE = 'vineland_token';

const db = new WebDB();
const app = express();
app.use(express.json({ limit: '2mb' }));
app.use(cookieParser());

// ---- helpers ----
function setAuthCookie(res, user) {
  const token = jwt.sign({ id: user.id, username: user.username }, JWT_SECRET, { expiresIn: '7d' });
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', maxAge: 7 * 24 * 3600 * 1000, secure: process.env.NODE_ENV === 'production' });
}
function auth(req, res, next) {
  try {
    const t = req.cookies[COOKIE];
    if (!t) return res.status(401).json({ error: 'UNAUTHENTICATED' });
    req.user = jwt.verify(t, JWT_SECRET);
    next();
  } catch (e) { return res.status(401).json({ error: 'UNAUTHENTICATED' }); }
}
const ok = (res, data) => res.json(data);
const bad = (res, e, code = 400) => res.status(code).json({ error: (e && e.message) || String(e) });

// ---- auth routes ----
app.post('/api/auth/register', async (req, res) => {
  try {
    const { username, password } = req.body || {};
    if (!username || !password || password.length < 8) return bad(res, new Error('بيانات غير صالحة (كلمة المرور ٨ أحرف على الأقل)'));
    const u = await db.register(username.trim(), password);
    setAuthCookie(res, u); ok(res, { username: u.username });
  } catch (e) { bad(res, e.message === 'USERNAME_TAKEN' ? new Error('اسم المستخدم مستخدم بالفعل') : e); }
});
app.post('/api/auth/login', async (req, res) => {
  try {
    const { username, password } = req.body || {};
    const u = await db.verify((username || '').trim(), password || '');
    if (!u) return bad(res, new Error('بيانات الدخول غير صحيحة'), 401);
    setAuthCookie(res, u); ok(res, { username: u.username });
  } catch (e) { bad(res, e); }
});
app.post('/api/auth/logout', (req, res) => { res.clearCookie(COOKIE); ok(res, { ok: true }); });
app.get('/api/auth/me', auth, (req, res) => ok(res, { username: req.user.username }));

// ---- data routes (all require auth) ----
const uid = (req) => req.user.id;
app.get('/api/patients', auth, (req, res) => { try { ok(res, db.listPatients(uid(req), req.query.search || '')); } catch (e) { bad(res, e); } });
app.get('/api/patients/:id', auth, (req, res) => { try { ok(res, db.getPatient(uid(req), +req.params.id)); } catch (e) { bad(res, e); } });
app.post('/api/patients', auth, (req, res) => { try { ok(res, db.addPatient(uid(req), req.body)); } catch (e) { bad(res, e); } });
app.put('/api/patients/:id', auth, (req, res) => { try { ok(res, db.updatePatient(uid(req), +req.params.id, req.body)); } catch (e) { bad(res, e); } });
app.delete('/api/patients/:id', auth, (req, res) => { try { ok(res, db.deletePatient(uid(req), +req.params.id)); } catch (e) { bad(res, e); } });

app.get('/api/sessions', auth, (req, res) => { try { ok(res, db.listSessions(uid(req), +req.query.patientId)); } catch (e) { bad(res, e); } });
app.post('/api/sessions', auth, (req, res) => { try { const { patientId, examiner, sessionDate } = req.body; ok(res, db.createSession(uid(req), patientId, examiner, sessionDate)); } catch (e) { bad(res, e); } });

app.get('/api/results', auth, (req, res) => {
  try {
    if (req.query.sessionId) return ok(res, db.resultsForSession(uid(req), +req.query.sessionId));
    if (req.query.patientId) return ok(res, db.resultsForPatient(uid(req), +req.query.patientId));
    ok(res, []);
  } catch (e) { bad(res, e); }
});
app.post('/api/results', auth, (req, res) => { try { ok(res, db.saveScaleResult(uid(req), req.body)); } catch (e) { bad(res, e); } });

app.get('/api/report', auth, (req, res) => { try { ok(res, db.getFinalReport(uid(req), +req.query.sessionId)); } catch (e) { bad(res, e); } });
app.post('/api/report', auth, (req, res) => { try { const { sessionId, patientId, html, text } = req.body; ok(res, db.saveFinalReport(uid(req), sessionId, patientId, html, text)); } catch (e) { bad(res, e); } });

app.get('/api/stats', auth, (req, res) => { try { ok(res, db.stats(uid(req))); } catch (e) { bad(res, e); } });

// ---- static frontend ----
app.use(express.static(path.join(__dirname, 'public')));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.get('/healthz', (req, res) => res.send('ok'));

db.init().then(() => {
  app.listen(PORT, '0.0.0.0', () => console.log(`Vineland Web running on :${PORT}  (users: ${db.userCount()})`));
}).catch((e) => { console.error('DB init failed:', e); process.exit(1); });
