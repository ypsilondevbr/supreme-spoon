'use strict';
// ================== LOGIN (server-side) ==================
// Contas fixas, checagem no servidor, token assinado por HMAC. A senha nunca
// aparece no código da página; o token não pode ser forjado sem o segredo
// do servidor. Cada conta tem um papel: 'admin' vê tudo (logs por
// usuário, alertas do anti-cheat); 'user' vê a própria
// mesa e o ranking.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// user: [senha, papel, nome de exibição padrão]
const ACCOUNT_TABLE = {
  admin:          ['mota7',                   'admin', 'Administrador'],
  igor:           ['sigma123',                'user',  'Igor'],
  isaac:          ['ciadejanauba1237',        'user',  'Isaac'],
  tants:          ['tants1010',               'user',  'Tants'],
  teteuviciado:   ['euparoquandoeuquiser123', 'user',  'Teteu'],
  fernandosigma:  ['fiz10kontem',             'user',  'Fernando']
};

// Compatibilidade com quem só precisa saber quais usuários existem.
const ACCOUNTS = Object.fromEntries(Object.entries(ACCOUNT_TABLE).map(([u, v]) => [u, v[0]]));

const { DATA_DIR } = require('./db');
const SECRET_PATH = path.join(DATA_DIR, '.session-secret');

function getSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  try {
    return fs.readFileSync(SECRET_PATH, 'utf8').trim();
  } catch (e) {
    const secret = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(SECRET_PATH, secret, { mode: 0o600 });
    return secret;
  }
}
const SECRET = getSecret();
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000; // 12h

function sign(payload) {
  return crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
}

function issueToken(user, ttlMs) {
  const expires = Date.now() + (ttlMs || TOKEN_TTL_MS);
  const payload = `${user}.${expires}`;
  return Buffer.from(`${payload}.${sign(payload)}`).toString('base64url');
}

function verifyToken(token) {
  try {
    const decoded = Buffer.from(token, 'base64url').toString('utf8');
    const parts = decoded.split('.');
    if (parts.length !== 3) return null;
    const [user, expiresStr, sig] = parts;
    const expected = sign(`${user}.${expiresStr}`);
    const a = Buffer.from(sig), b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    if (Date.now() > Number(expiresStr)) return null;
    if (!ACCOUNT_TABLE[user]) return null;
    return { user, role: ACCOUNT_TABLE[user][1] };
  } catch (e) {
    return null;
  }
}

function login(user, pass) {
  const u = String(user || '').trim().toLowerCase();
  const row = ACCOUNT_TABLE[u];
  if (!row) return null;
  const a = Buffer.from(row[0]), b = Buffer.from(String(pass == null ? '' : pass));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return issueToken(u);
}

function roleOf(user) { const r = ACCOUNT_TABLE[user]; return r ? r[1] : null; }
function displayNameOf(user) { const r = ACCOUNT_TABLE[user]; return r ? r[2] : user; }
function listUsers() {
  return Object.keys(ACCOUNT_TABLE).map(u => ({ user: u, role: ACCOUNT_TABLE[u][1], defaultName: ACCOUNT_TABLE[u][2] }));
}

module.exports = { login, verifyToken, issueToken, ACCOUNTS, roleOf, displayNameOf, listUsers };
