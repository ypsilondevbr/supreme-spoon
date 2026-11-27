'use strict';
// ================== PLATAFORMA — PERFIL, RANKING, ANTI-CHEAT, LOGS ==================
// Tabelas próprias (prefixo plat_). Não participa do sinal: só registra o que
// a mesa já gravou, para ranking, vitrine ao vivo e auditoria.

const auth = require('./auth');

// ---------------------------------------------------------------- schema
function initSchema(db) {
  db.exec(`
CREATE TABLE IF NOT EXISTS plat_profiles (
  user TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  avatar TEXT,                 -- data URL (imagem pequena) ou vazio
  accent TEXT NOT NULL DEFAULT '#8b1f2f',
  theme TEXT NOT NULL DEFAULT 'light',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS plat_activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user TEXT NOT NULL,
  session_id TEXT NOT NULL,
  hand_n INTEGER NOT NULL,
  mode TEXT NOT NULL,          -- 'bot' (versões antigas também gravaram 'human')
  signal TEXT,                 -- lado sinalizado antes da mão
  real_result TEXT,            -- o que saiu
  status TEXT,                 -- ACERTO | ERRO | NEUTRO
  ts TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_plat_activity_user ON plat_activity(user, id);
CREATE INDEX IF NOT EXISTS idx_plat_activity_session ON plat_activity(session_id, id);

CREATE TABLE IF NOT EXISTS plat_timing (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  user TEXT NOT NULL,
  hand_n INTEGER NOT NULL,
  bulk INTEGER NOT NULL DEFAULT 0,   -- 1 = veio de "colar sequência" (isento)
  at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_plat_timing_session ON plat_timing(session_id, id);

CREATE TABLE IF NOT EXISTS plat_flags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user TEXT NOT NULL,
  session_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  detail TEXT,
  ts TEXT NOT NULL,
  reviewed INTEGER NOT NULL DEFAULT 0,
  purged INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS plat_presence (
  session_id TEXT PRIMARY KEY,
  user TEXT NOT NULL,
  label TEXT,
  hands INTEGER NOT NULL DEFAULT 0,
  last_result TEXT,
  last_signal TEXT,
  last_status TEXT,
  updated_at TEXT NOT NULL
);
`);
}

function nowIso() { return new Date().toISOString(); }

// ---------------------------------------------------------------- perfil
function getProfile(db, user) {
  const row = db.prepare('SELECT * FROM plat_profiles WHERE user = ?').get(user);
  if (row) return { user: row.user, displayName: row.display_name, avatar: row.avatar || null, accent: row.accent, theme: row.theme, role: auth.roleOf(user) };
  return { user, displayName: auth.displayNameOf(user), avatar: null, accent: '#8b1f2f', theme: 'light', role: auth.roleOf(user) };
}

function saveProfile(db, user, patch) {
  const cur = getProfile(db, user);
  const name = String(patch.displayName == null ? cur.displayName : patch.displayName).trim().slice(0, 28) || cur.displayName;
  let avatar = patch.avatar === undefined ? cur.avatar : patch.avatar;
  if (avatar && !/^data:image\/(png|jpeg|webp);base64,/.test(avatar)) avatar = cur.avatar;
  if (avatar && avatar.length > 400000) avatar = cur.avatar; // ~300 KB de imagem
  const accent = /^#[0-9a-fA-F]{6}$/.test(patch.accent || '') ? patch.accent : cur.accent;
  const theme = patch.theme === 'dark' || patch.theme === 'light' ? patch.theme : cur.theme;
  db.prepare(`INSERT INTO plat_profiles (user, display_name, avatar, accent, theme, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(user) DO UPDATE SET display_name = excluded.display_name, avatar = excluded.avatar,
      accent = excluded.accent, theme = excluded.theme, updated_at = excluded.updated_at`)
    .run(user, name, avatar || null, accent, theme, nowIso());
  return getProfile(db, user);
}

// ---------------------------------------------------------------- registro de mão
// Chamado pelas rotas DEPOIS que a mesa gravou a mão. Só escreve em plat_*.
function recordHand(db, { user, sessionId, handN, bulk, signal, realResult, status, label }) {
  db.prepare('INSERT INTO plat_timing (session_id, user, hand_n, bulk, at_ms) VALUES (?, ?, ?, ?, ?)')
    .run(sessionId, user, handN, bulk ? 1 : 0, Date.now());
  db.prepare('INSERT INTO plat_activity (user, session_id, hand_n, mode, signal, real_result, status, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(user, sessionId, handN, 'bot', signal || null, realResult || null, status || null, nowIso());
  db.prepare(`INSERT INTO plat_presence (session_id, user, label, hands, last_result, last_signal, last_status, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(session_id) DO UPDATE SET user = excluded.user, label = excluded.label, hands = excluded.hands,
      last_result = excluded.last_result, last_signal = excluded.last_signal, last_status = excluded.last_status,
      updated_at = excluded.updated_at`)
    .run(sessionId, user, label || 'Mesa', handN, realResult || null, signal || null, status || null, nowIso());
  if (!bulk) checkPace(db, user, sessionId);
}

// ---------------------------------------------------------------- anti-cheat
// Regra desenhada para NÃO gerar falso positivo. Só olha mãos registradas
// UMA A UMA (colar sequência é isento, porque repor rodadas perdidas de uma
// vez é uso legítimo). Exige volume alto e ritmo sustentado: a MEDIANA dos
// intervalos precisa ser absurda, não a média — assim, uma rajada curta de
// cliques para recuperar o atraso nunca marca ninguém. Nunca bane: só grava
// um aviso para o administrador decidir.
const PACE_WINDOW = 30;        // mãos individuais consecutivas analisadas
const PACE_MEDIAN_MS = 3500;   // mediana abaixo disso é fisicamente improvável numa mesa real
const PACE_COOLDOWN_MS = 30 * 60 * 1000;

function median(arr) {
  if (!arr.length) return null;
  const s = arr.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function checkPace(db, user, sessionId) {
  const rows = db.prepare('SELECT bulk, at_ms FROM plat_timing WHERE session_id = ? ORDER BY id DESC LIMIT ?')
    .all(sessionId, PACE_WINDOW);
  if (rows.length < PACE_WINDOW) return null;
  if (rows.some(r => r.bulk)) return null; // qualquer colagem na janela → isenta

  const times = rows.map(r => r.at_ms).reverse();
  const gaps = [];
  for (let i = 1; i < times.length; i++) gaps.push(times[i] - times[i - 1]);
  const med = median(gaps);
  if (med == null || med >= PACE_MEDIAN_MS) return null;

  const last = db.prepare('SELECT ts FROM plat_flags WHERE session_id = ? AND reason = ? ORDER BY id DESC LIMIT 1')
    .get(sessionId, 'RITMO_IMPOSSIVEL');
  if (last && Date.now() - new Date(last.ts).getTime() < PACE_COOLDOWN_MS) return null;

  const detail = `Mediana de ${Math.round(med)} ms entre ${PACE_WINDOW} mãos registradas uma a uma. `
    + 'Nenhuma colagem de sequência na janela. Apenas um aviso — nada foi bloqueado.';
  db.prepare('INSERT INTO plat_flags (user, session_id, reason, detail, ts) VALUES (?, ?, ?, ?, ?)')
    .run(user, sessionId, 'RITMO_IMPOSSIVEL', detail, nowIso());
  return { reason: 'RITMO_IMPOSSIVEL', medianMs: med };
}

function listFlags(db, onlyOpen) {
  const rows = onlyOpen
    ? db.prepare('SELECT * FROM plat_flags WHERE reviewed = 0 ORDER BY id DESC LIMIT 100').all()
    : db.prepare('SELECT * FROM plat_flags ORDER BY id DESC LIMIT 100').all();
  return rows.map(f => ({
    id: f.id, user: f.user, sessionId: f.session_id, reason: f.reason,
    detail: f.detail, ts: f.ts, reviewed: !!f.reviewed, purged: !!f.purged
  }));
}

function reviewFlag(db, flagId) {
  db.prepare('UPDATE plat_flags SET reviewed = 1 WHERE id = ?').run(flagId);
  return { ok: true };
}

// Tira uma mesa do ranking (mãos marcadas como não reais e atividade apagada).
function purgeSession(db, sessionId, flagId) {
  const n = db.prepare('UPDATE hands SET learned = 0 WHERE session_id = ? AND learned = 1').run(sessionId).changes;
  db.prepare('DELETE FROM plat_activity WHERE session_id = ?').run(sessionId);
  if (flagId) db.prepare('UPDATE plat_flags SET purged = 1, reviewed = 1 WHERE id = ?').run(flagId);
  return { ok: true, revertedHands: n };
}

// ---------------------------------------------------------------- ranking
function ranking(db) {
  const rows = db.prepare(`
    SELECT user, COUNT(*) hands,
           SUM(CASE WHEN status = 'ACERTO' THEN 1 ELSE 0 END) hits,
           SUM(CASE WHEN status = 'ERRO'   THEN 1 ELSE 0 END) misses,
           MAX(ts) last_ts
    FROM plat_activity WHERE mode = 'bot' GROUP BY user ORDER BY hands DESC
  `).all();
  const flagged = new Set(db.prepare('SELECT DISTINCT user FROM plat_flags WHERE reviewed = 0').all().map(r => r.user));
  return rows.map((r, i) => {
    const decided = r.hits + r.misses;
    return {
      position: i + 1,
      user: r.user,
      displayName: getProfile(db, r.user).displayName,
      avatar: getProfile(db, r.user).avatar,
      hands: r.hands,
      decided,
      accuracy: decided ? r.hits / decided : null,
      lastAt: r.last_ts,
      underReview: flagged.has(r.user)
    };
  });
}

// ---------------------------------------------------------------- mesas ao vivo
function liveTables(db) {
  const rows = db.prepare('SELECT * FROM plat_presence ORDER BY updated_at DESC LIMIT 30').all();
  return rows.map(p => {
    const prof = getProfile(db, p.user);
    return {
      sessionId: p.session_id, user: p.user, displayName: prof.displayName, avatar: prof.avatar,
      label: p.label, hands: p.hands, lastResult: p.last_result, lastSignal: p.last_signal,
      lastStatus: p.last_status, updatedAt: p.updated_at
    };
  });
}

// ---------------------------------------------------------------- logs por usuário (admin)
function userBlocks(db, user, limit) {
  const rows = db.prepare('SELECT * FROM plat_activity WHERE user = ? ORDER BY id DESC LIMIT ?')
    .all(user, Math.min(500, limit || 200));
  const bySession = new Map();
  for (const r of rows) {
    if (!bySession.has(r.session_id)) bySession.set(r.session_id, []);
    bySession.get(r.session_id).push(r);
  }
  return [...bySession.entries()].map(([sessionId, items]) => {
    const bot = items.filter(i => i.mode === 'bot');
    const rate = arr => {
      const d = arr.filter(i => i.status === 'ACERTO' || i.status === 'ERRO');
      return d.length ? d.filter(i => i.status === 'ACERTO').length / d.length : null;
    };
    return {
      sessionId, hands: bot.length,
      botAccuracy: rate(bot),
      from: items[items.length - 1].ts, to: items[0].ts,
      rows: items.map(i => ({ handN: i.hand_n, mode: i.mode, signal: i.signal, real: i.real_result, status: i.status, ts: i.ts }))
    };
  }).sort((a, b) => (a.to < b.to ? 1 : -1));
}

module.exports = {
  initSchema, getProfile, saveProfile, recordHand,
  listFlags, reviewFlag, purgeSession, ranking, liveTables, userBlocks,
  PACE_WINDOW, PACE_MEDIAN_MS
};
