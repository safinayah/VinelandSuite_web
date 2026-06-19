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
/**
 * Server-side encrypted SQLite data layer (educational web version).
 *
 *  - One shared SQLite database powered by sql.js (WASM, no native build).
 *  - Persisted to DATA_DIR (a local or hosted folder) as an AES-256-GCM encrypted file.
 *  - The file is encrypted with a server master key (env DB_KEY) so data at rest
 *    on the volume is unreadable without it.
 *  - Multi-user: each psychologist/student has an account (bcrypt password).
 *    All patient data is scoped by user_id so accounts don't see each other's data.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const initSqlJs = require('sql.js');
const bcrypt = require('bcryptjs');

class WebDB {
  constructor() {
    this.dataDir = process.env.DATA_DIR || path.join(__dirname, 'data');
    this.dbPath = path.join(this.dataDir, 'vineland.db.enc');
    this.metaPath = path.join(this.dataDir, 'vineland.meta.json');
    this.SQL = null;
    this.db = null;
    this.key = null;
    fs.mkdirSync(this.dataDir, { recursive: true });
  }

  async init() {
    const wasmPath = require.resolve('sql.js/dist/sql-wasm.wasm');
    this.SQL = await initSqlJs({ locateFile: () => wasmPath });

    const master = process.env.DB_KEY || 'CHANGE_ME_INSECURE_DEFAULT_KEY';
    let salt;
    if (fs.existsSync(this.metaPath)) {
      salt = Buffer.from(JSON.parse(fs.readFileSync(this.metaPath, 'utf8')).salt, 'base64');
    } else {
      salt = crypto.randomBytes(16);
      fs.writeFileSync(this.metaPath, JSON.stringify({ salt: salt.toString('base64') }));
    }
    this.key = crypto.scryptSync(master, salt, 32, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });

    if (fs.existsSync(this.dbPath)) {
      const bytes = this._decrypt(fs.readFileSync(this.dbPath));
      this.db = new this.SQL.Database(new Uint8Array(bytes));
    } else {
      this.db = new this.SQL.Database();
    }
    this._schema();
    this._persist();
  }

  _encrypt(buf) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const enc = Buffer.concat([c.update(buf), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), enc]);
  }
  _decrypt(blob) {
    const iv = blob.subarray(0, 12), tag = blob.subarray(12, 28), data = blob.subarray(28);
    const d = crypto.createDecipheriv('aes-256-gcm', this.key, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(data), d.final()]);
  }
  _persist() {
    const data = Buffer.from(this.db.export());
    const tmp = this.dbPath + '.tmp';
    fs.writeFileSync(tmp, this._encrypt(data));
    fs.renameSync(tmp, this.dbPath);
  }
  _all(sql, params = []) {
    const st = this.db.prepare(sql); st.bind(params);
    const rows = []; while (st.step()) rows.push(st.getAsObject()); st.free();
    return rows;
  }
  _run(sql, params = []) {
    this.db.run(sql, params);
    const r = this._all('SELECT last_insert_rowid() AS id');
    this._persist();
    return r[0] ? r[0].id : null;
  }

  _schema() {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS app_user (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS patient (
        id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL,
        full_name TEXT NOT NULL, national_id TEXT, gender TEXT, dob TEXT,
        guardian_name TEXT, contact TEXT, diagnosis TEXT, notes TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS assessment_session (
        id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, patient_id INTEGER NOT NULL,
        examiner_name TEXT, session_date TEXT, status TEXT DEFAULT 'open', notes TEXT, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS scale_result (
        id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, session_id INTEGER NOT NULL, patient_id INTEGER NOT NULL,
        scale_key TEXT NOT NULL, scale_name TEXT, age_category TEXT, chrono_age_years INTEGER, chrono_age_months INTEGER,
        raw_total REAL, standard_score REAL, stanine REAL, age_equivalent TEXT, level_label TEXT,
        result_json TEXT, items_json TEXT, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS final_report (
        id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, session_id INTEGER NOT NULL, patient_id INTEGER NOT NULL,
        report_html TEXT, report_text TEXT, generated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_pat_user ON patient(user_id);
      CREATE INDEX IF NOT EXISTS idx_res_session ON scale_result(session_id);
      CREATE INDEX IF NOT EXISTS idx_res_patient ON scale_result(patient_id);
    `);
  }

  // ---- auth ----
  async register(username, password) {
    if (this._all('SELECT id FROM app_user WHERE username=?', [username]).length) throw new Error('USERNAME_TAKEN');
    const hash = await bcrypt.hash(password, 10);
    const id = this._run('INSERT INTO app_user (username,password_hash,created_at) VALUES (?,?,?)',
      [username, hash, new Date().toISOString()]);
    return { id, username };
  }
  async verify(username, password) {
    const u = this._all('SELECT * FROM app_user WHERE username=?', [username])[0];
    if (!u) return null;
    const ok = await bcrypt.compare(password, u.password_hash);
    return ok ? { id: u.id, username: u.username } : null;
  }
  userCount() { return this._all('SELECT COUNT(*) AS c FROM app_user')[0].c; }

  // ---- patients (scoped by user) ----
  listPatients(uid, search = '') {
    const like = `%${search}%`;
    return this._all(
      `SELECT p.*,
        (SELECT COUNT(*) FROM assessment_session s WHERE s.patient_id=p.id) AS sessions_count,
        (SELECT MAX(s.session_date) FROM assessment_session s WHERE s.patient_id=p.id) AS last_session
       FROM patient p WHERE p.user_id=?1 AND (?2='' OR p.full_name LIKE ?3 OR IFNULL(p.national_id,'') LIKE ?3)
       ORDER BY p.updated_at DESC`, [uid, search, like]);
  }
  getPatient(uid, id) { return this._all('SELECT * FROM patient WHERE id=? AND user_id=?', [id, uid])[0] || null; }
  addPatient(uid, p) {
    const now = new Date().toISOString();
    return this._run(`INSERT INTO patient (user_id,full_name,national_id,gender,dob,guardian_name,contact,diagnosis,notes,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [uid, p.full_name, p.national_id||null, p.gender||null, p.dob||null, p.guardian_name||null, p.contact||null, p.diagnosis||null, p.notes||null, now, now]);
  }
  updatePatient(uid, id, p) {
    if (!this.getPatient(uid, id)) throw new Error('NOT_FOUND');
    this._run(`UPDATE patient SET full_name=?,national_id=?,gender=?,dob=?,guardian_name=?,contact=?,diagnosis=?,notes=?,updated_at=? WHERE id=? AND user_id=?`,
      [p.full_name, p.national_id||null, p.gender||null, p.dob||null, p.guardian_name||null, p.contact||null, p.diagnosis||null, p.notes||null, new Date().toISOString(), id, uid]);
    return true;
  }
  deletePatient(uid, id) {
    if (!this.getPatient(uid, id)) throw new Error('NOT_FOUND');
    this.db.run('DELETE FROM scale_result WHERE patient_id=? AND user_id=?', [id, uid]);
    this.db.run('DELETE FROM final_report WHERE patient_id=? AND user_id=?', [id, uid]);
    this.db.run('DELETE FROM assessment_session WHERE patient_id=? AND user_id=?', [id, uid]);
    this._run('DELETE FROM patient WHERE id=? AND user_id=?', [id, uid]);
    return true;
  }

  // ---- sessions ----
  createSession(uid, patientId, examiner, date) {
    if (!this.getPatient(uid, patientId)) throw new Error('NOT_FOUND');
    return this._run('INSERT INTO assessment_session (user_id,patient_id,examiner_name,session_date,status,created_at) VALUES (?,?,?,?,?,?)',
      [uid, patientId, examiner||null, date||new Date().toISOString().slice(0,10), 'open', new Date().toISOString()]);
  }
  listSessions(uid, patientId) {
    return this._all(`SELECT s.*, (SELECT COUNT(*) FROM scale_result r WHERE r.session_id=s.id) AS scales_count
      FROM assessment_session s WHERE s.patient_id=? AND s.user_id=? ORDER BY s.session_date DESC, s.id DESC`, [patientId, uid]);
  }

  // ---- results ----
  saveScaleResult(uid, r) {
    this.db.run('DELETE FROM scale_result WHERE session_id=? AND scale_key=? AND user_id=?', [r.session_id, r.scale_key, uid]);
    return this._run(`INSERT INTO scale_result
      (user_id,session_id,patient_id,scale_key,scale_name,age_category,chrono_age_years,chrono_age_months,raw_total,standard_score,stanine,age_equivalent,level_label,result_json,items_json,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [uid, r.session_id, r.patient_id, r.scale_key, r.scale_name||null, r.age_category||null,
       r.chrono_age_years??null, r.chrono_age_months??null, r.raw_total??null, r.standard_score??null, r.stanine??null,
       r.age_equivalent||null, r.level_label||null, JSON.stringify(r.result_json||{}), JSON.stringify(r.items_json||[]), new Date().toISOString()]);
  }
  resultsForSession(uid, sessionId) { return this._all('SELECT * FROM scale_result WHERE session_id=? AND user_id=? ORDER BY id', [sessionId, uid]); }
  resultsForPatient(uid, patientId) {
    return this._all(`SELECT r.*, s.session_date FROM scale_result r JOIN assessment_session s ON s.id=r.session_id
      WHERE r.patient_id=? AND r.user_id=? ORDER BY s.session_date, r.id`, [patientId, uid]);
  }
  saveFinalReport(uid, sessionId, patientId, html, text) {
    this.db.run('DELETE FROM final_report WHERE session_id=? AND user_id=?', [sessionId, uid]);
    return this._run('INSERT INTO final_report (user_id,session_id,patient_id,report_html,report_text,generated_at) VALUES (?,?,?,?,?,?)',
      [uid, sessionId, patientId, html||'', text||'', new Date().toISOString()]);
  }
  getFinalReport(uid, sessionId) { return this._all('SELECT * FROM final_report WHERE session_id=? AND user_id=?', [sessionId, uid])[0] || null; }

  // ---- stats ----
  stats(uid) {
    const one = (q, p=[]) => this._all(q, p);
    return {
      patients: one('SELECT COUNT(*) AS c FROM patient WHERE user_id=?', [uid])[0].c,
      sessions: one('SELECT COUNT(*) AS c FROM assessment_session WHERE user_id=?', [uid])[0].c,
      results: one('SELECT COUNT(*) AS c FROM scale_result WHERE user_id=?', [uid])[0].c,
      byScale: one(`SELECT scale_key, COUNT(*) AS c, ROUND(AVG(standard_score),1) AS avg_ss FROM scale_result WHERE user_id=? AND standard_score IS NOT NULL GROUP BY scale_key`, [uid]),
      recent: one(`SELECT r.scale_name, r.standard_score, r.created_at, p.full_name FROM scale_result r JOIN patient p ON p.id=r.patient_id WHERE r.user_id=? ORDER BY r.created_at DESC LIMIT 8`, [uid]),
      genderDist: one(`SELECT IFNULL(gender,'غير محدد') AS gender, COUNT(*) AS c FROM patient WHERE user_id=? GROUP BY gender`, [uid]),
    };
  }
}

module.exports = { WebDB };
