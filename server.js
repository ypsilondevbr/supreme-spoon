'use strict';
// ================== SERVIDOR (Node puro, zero dependências) ==================
// http nativo + node:sqlite. Roda com "node server.js" em qualquer lugar que
// tenha Node 22+, sem npm install. Lógica em src/: table.js (mesa e sinais),
// bot/ (o bot único), platform.js (perfil, ranking, anti-cheat), auth.js, db.js.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { db, DB_PATH } = require('./src/db');
const core = require('./src/table');
core.migrate(db);
const authMod = require('./src/auth');
const platform = require('./src/platform');
platform.initSchema(db);
const ingest = require('./src/ingest');
ingest.initSchema(db);
const stream = require('./src/stream');

const PORT = process.env.PORT || 8787;
const INGEST_TOKEN = process.env.INGEST_TOKEN || '';   // chave do coletor (header X-Ingest-Key)
// Dono das mesas que a coleta liga sozinha (mesa real nova → mesa do site).
// Vazio desliga: aí a mesa precisa ser ligada em Administração → Coleta.
const INGEST_AUTO_USER = process.env.INGEST_AUTO_USER == null ? 'admin' : process.env.INGEST_AUTO_USER;
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_SESSIONS_PER_USER = 40;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

// Cabeçalhos de segurança em toda resposta. A política de conteúdo permite
// só o que o site realmente usa: script e estilo do próprio domínio, mais os
// blocos <script>/<style> inline das páginas, fontes do Google e imagens em
// data: (as fotos de perfil). Nada de <iframe>, nada de plugin, nada de
// formulário apontando para fora.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'"
].join('; ');

function secureHeaders(extra) {
  return Object.assign({
    'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Permissions-Policy': 'geolocation=(), microphone=(), camera=(), payment=()'
  }, extra || {});
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, secureHeaders({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  }));
  res.end(body);
}

function sendText(res, status, text, contentType) {
  const body = String(text);
  res.writeHead(status, secureHeaders({ 'Content-Type': contentType || 'text/plain; charset=utf-8', 'Content-Length': Buffer.byteLength(body) }));
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > 1_000_000) { reject(new core.HttpError(413, 'Corpo da requisição grande demais')); req.destroy(); return; }
      data += chunk;
    });
    req.on('end', () => {
      if (!data) return resolve({});
      try { resolve(JSON.parse(data)); }
      catch (e) { reject(new core.HttpError(400, 'JSON inválido')); }
    });
    req.on('error', reject);
  });
}

function getAuth(req) {
  const h = req.headers['authorization'] || '';
  const m = /^Bearer\s+(.+)$/i.exec(h);
  if (!m) return null;
  return authMod.verifyToken(m[1]);
}

// Páginas antigas que deixaram de existir na v4 (o Bot Exclusivo virou parte do bot único).
const MOVED = { '/human.html': '/' };

function serveStatic(req, res, pathname) {
  if (MOVED[pathname]) { res.writeHead(301, secureHeaders({ Location: MOVED[pathname] })); res.end(); return; }
  let filePath = pathname === '/' ? '/index.html' : pathname;
  filePath = path.normalize(filePath).replace(/^(\.\.[/\\])+/, '');
  const full = path.join(PUBLIC_DIR, filePath);
  // O separador no fim impede que "/publico-secreto" passe por ser prefixo
  // de "/public". Só o próprio diretório e o que está dentro dele valem.
  if (full !== PUBLIC_DIR && !full.startsWith(PUBLIC_DIR + path.sep)) { sendText(res, 403, 'Proibido'); return; }
  fs.readFile(full, (err, data) => {
    if (err) { sendText(res, 404, 'Não encontrado'); return; }
    const ext = path.extname(full);
    res.writeHead(200, secureHeaders({ 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': data.length }));
    res.end(data);
  });
}

const routes = [];
function route(method, pattern, handler) {
  const keys = [];
  const regex = new RegExp('^' + pattern.replace(/:[^/]+/g, m => { keys.push(m.slice(1)); return '([^/]+)'; }) + '$');
  routes.push({ method, regex, keys, handler });
}

function matchRoute(method, pathname) {
  for (const r of routes) {
    if (r.method !== method) continue;
    const m = r.regex.exec(pathname);
    if (!m) continue;
    const params = {};
    r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
    return { handler: r.handler, params };
  }
  return null;
}

// ---------- Limite de tentativas de login ----------
// Contador em memória por origem (IP + usuário tentado). Sem ele, as senhas
// fixas do site ficavam abertas a força bruta: oito caracteres caem em horas
// quando dá para tentar sem parar. Trava em janelas crescentes e esquece
// sozinho depois do período — nenhuma conta fica bloqueada para sempre.
const LOGIN_MAX_TRIES = 8;             // tentativas erradas antes de travar
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_LOCK_MS = 15 * 60 * 1000;
const loginTries = new Map();

function clientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (fwd) return String(fwd).split(',')[0].trim();
  return req.socket.remoteAddress || 'desconhecido';
}

function loginGate(key) {
  const now = Date.now();
  const rec = loginTries.get(key);
  if (!rec) return { allowed: true };
  if (rec.lockedUntil && now < rec.lockedUntil) {
    return { allowed: false, retryAfter: Math.ceil((rec.lockedUntil - now) / 1000) };
  }
  if (now - rec.first > LOGIN_WINDOW_MS) { loginTries.delete(key); return { allowed: true }; }
  return { allowed: true };
}

function loginFailed(key) {
  const now = Date.now();
  const rec = loginTries.get(key) || { count: 0, first: now };
  if (now - rec.first > LOGIN_WINDOW_MS) { rec.count = 0; rec.first = now; rec.lockedUntil = 0; }
  rec.count++;
  if (rec.count >= LOGIN_MAX_TRIES) rec.lockedUntil = now + LOGIN_LOCK_MS;
  loginTries.set(key, rec);
}

function loginOk(key) { loginTries.delete(key); }

// Limpeza periódica, para o mapa não crescer sem fim.
setInterval(() => {
  const now = Date.now();
  for (const [k, r] of loginTries) {
    if (now - r.first > LOGIN_WINDOW_MS && (!r.lockedUntil || now > r.lockedUntil)) loginTries.delete(k);
  }
}, 5 * 60 * 1000).unref();

// Estado completo da mesa para a tela: sinal, placar, mãos e situação da coleta.
function stateFor(sessionId) {
  return Object.assign(core.fullState(db, sessionId), { coleta: ingest.statusDaMesa(db, sessionId) });
}
// Avisa quem está com a mesa aberta. O estado só é calculado se houver ouvinte.
function publish(sessionId, tipo) {
  try {
    if (tipo === 'status') stream.publicar(sessionId, 'status', () => ({ coleta: ingest.statusDaMesa(db, sessionId) }));
    else stream.publicar(sessionId, tipo, () => stateFor(sessionId));
  } catch (e) { console.error('stream', e.message); }
}

// Responde com o estado novo e avisa as outras abas abertas na mesa.
function respond(res, sessionId, tipo) {
  const st = stateFor(sessionId);
  sendJson(res, 200, st);
  stream.publicar(sessionId, tipo, st);
}

// Stream da mesa (SSE). EventSource não manda cabeçalho, então a credencial
// vem em ?t=. Para não deixar o token de login em URL (histórico, logs de
// proxy), a tela pede antes um bilhete de 2 minutos em /stream-ticket.
route('POST', '/api/sessions/:id/stream-ticket', authed(async (req, res, params) => {
  sendJson(res, 200, { ticket: authMod.issueToken(req.user, 2 * 60 * 1000) });
}));
route('GET', '/api/sessions/:id/stream', async (req, res, params, query) => {
  const auth = authMod.verifyToken(String(query.get('t') || ''));
  if (!auth) return sendJson(res, 401, { error: 'Não autenticado' });
  req.user = auth.user; req.role = auth.role;
  const deny = assertOwnsSession(params.id, req);
  if (deny) return sendJson(res, deny.status, { error: deny.error });
  stream.abrir(req, res, params.id);
});

// ---------- Rotas públicas ----------
route('POST', '/api/login', async (req, res) => {
  const body = await readBody(req);
  const user = String(body.user || '').trim().toLowerCase().slice(0, 64);
  const key = clientIp(req) + '|' + user;

  const gate = loginGate(key);
  if (!gate.allowed) {
    res.setHeader('Retry-After', String(gate.retryAfter));
    return sendJson(res, 429, { error: `Tentativas demais. Tente de novo em ${Math.ceil(gate.retryAfter / 60)} minuto(s).` });
  }

  const token = authMod.login(user, body.pass);
  if (!token) {
    loginFailed(key);
    return sendJson(res, 401, { error: 'Usuário ou senha inválidos.' });
  }
  loginOk(key);
  sendJson(res, 200, { token, user });
});

// ---------- Rotas autenticadas ----------
// Toda rota cujo caminho começa com /api/sessions/ e recebe um
// :id trabalha sobre UMA mesa. Sem esta guarda, qualquer pessoa autenticada
// alcançava a mesa de qualquer outra — lia, escrevia e apagava. A checagem
// mora aqui, num lugar só, para nenhuma rota nova nascer desprotegida.
const SESSION_SCOPED = /^\/api\/sessions\//;

function assertOwnsSession(sessionId, req) {
  const row = db.prepare('SELECT created_by FROM sessions WHERE id = ?').get(sessionId);
  if (!row) return { status: 404, error: 'Mesa não encontrada' };
  if (req.role === 'admin') return null;               // o administrador enxerga tudo
  if (row.created_by !== req.user) return { status: 403, error: 'Esta mesa pertence a outro usuário' };
  return null;
}

function authed(handler) {
  return async (req, res, params, query) => {
    const auth = getAuth(req);
    if (!auth) return sendJson(res, 401, { error: 'Não autenticado' });
    req.user = auth.user;
    req.role = auth.role;

    if (params && params.id && SESSION_SCOPED.test(new URL(req.url, 'http://localhost').pathname)) {
      const deny = assertOwnsSession(params.id, req);
      if (deny) return sendJson(res, deny.status, { error: deny.error });
    }
    return handler(req, res, params, query);
  };
}

// Só o administrador.
function adminOnly(handler) {
  return authed(async (req, res, params, query) => {
    if (req.role !== 'admin') return sendJson(res, 403, { error: 'Acesso restrito ao administrador' });
    return handler(req, res, params, query);
  });
}

// Registra a mão recém-aplicada nas tabelas da plataforma (ranking, mesas ao
// vivo, logs, anti-cheat). Lê o que a mesa já gravou em signals_log.
function logHand(sessionId, user, bulk) {
  try {
    const meta = db.prepare('SELECT label FROM sessions WHERE id = ?').get(sessionId);
    const seen = db.prepare('SELECT MAX(hand_n) m FROM plat_timing WHERE session_id = ?').get(sessionId);
    const from = seen && seen.m != null ? seen.m : 0;
    const rows = db.prepare('SELECT hand_n, signal, real_result, status FROM signals_log WHERE session_id = ? AND hand_n > ? ORDER BY hand_n ASC LIMIT 500')
      .all(sessionId, from);
    for (const r of rows) {
      platform.recordHand(db, {
        user, sessionId, handN: r.hand_n, bulk,
        signal: r.signal, realResult: r.real_result, status: r.status,
        label: meta ? meta.label : 'Mesa'
      });
    }
  } catch (e) { /* registro auxiliar nunca derruba a jogada */ }
}

route('GET', '/api/sessions', authed(async (req, res) => {
  const rows = db.prepare(`SELECT s.id, s.label, s.created_at,
      (SELECT COUNT(*) FROM hands h WHERE h.session_id = s.id) hands,
      (SELECT MAX(ts) FROM hands h WHERE h.session_id = s.id) last_ts
    FROM sessions s WHERE s.created_by = ? ORDER BY COALESCE(last_ts, s.created_at) DESC`).all(req.user);
  sendJson(res, 200, { sessions: rows });
}));

route('POST', '/api/sessions', authed(async (req, res) => {
  const body = await readBody(req);
  // Nome da mesa: aparado, sem caracteres de controle e limitado, para não
  // virar carga em cada resposta nem quebrar a leitura das telas.
  const label = String(body.label == null ? '' : body.label)
    .replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 60) || 'Mesa';

  // Teto de mesas por conta: sem isso, um laço criava mesas sem fim.
  const mine = db.prepare('SELECT COUNT(*) c FROM sessions WHERE created_by = ?').get(req.user).c;
  if (mine >= MAX_SESSIONS_PER_USER) {
    return sendJson(res, 429, { error: `Limite de ${MAX_SESSIONS_PER_USER} mesas por conta atingido. Apague alguma antes de abrir outra.` });
  }

  const id = crypto.randomUUID();
  db.prepare('INSERT INTO sessions (id, label, created_by, created_at) VALUES (?, ?, ?, ?)')
    .run(id, label, req.user, core.nowIso());
  sendJson(res, 201, { id });
}));

route('GET', '/api/sessions/:id', authed(async (req, res, params) => {
  sendJson(res, 200, stateFor(params.id));
}));

route('POST', '/api/sessions/:id/rename', authed(async (req, res, params) => {
  const body = await readBody(req);
  const label = String(body.label == null ? '' : body.label).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 60);
  if (!label) return sendJson(res, 400, { error: 'Nome vazio' });
  db.prepare('UPDATE sessions SET label = ? WHERE id = ?').run(label, params.id);
  respond(res, params.id, 'hand');
}));

route('DELETE', '/api/sessions/:id', authed(async (req, res, params) => {
  core.clearTable(db, params.id);
  db.prepare('DELETE FROM plat_presence WHERE session_id = ?').run(params.id);
  db.prepare('DELETE FROM sessions WHERE id = ?').run(params.id);
  sendJson(res, 200, { ok: true });
}));

route('GET', '/api/sessions/:id/logs', authed(async (req, res, params, query) => {
  const filter = query.get('filter') || 'all';
  const limit = Math.min(500, Number(query.get('limit')) || 200);
  sendJson(res, 200, core.sessionLogs(db, params.id, filter, limit));
}));

route('GET', '/api/sessions/:id/report', authed(async (req, res, params) => {
  sendText(res, 200, core.generateReport(db, params.id));
}));

route('POST', '/api/sessions/:id/hand', authed(async (req, res, params) => {
  const body = await readBody(req);
  core.applyNewHand(db, params.id, body.result);
  logHand(params.id, req.user, false);
  respond(res, params.id, 'hand');
}));

route('POST', '/api/sessions/:id/sequence', authed(async (req, res, params) => {
  const body = await readBody(req);
  const out = core.applySequence(db, params.id, body.text);
  if (out.invalid.length) return sendJson(res, 400, { error: 'Inválido: ' + out.invalid.join(', ') });
  logHand(params.id, req.user, true);
  respond(res, params.id, 'hand');
}));

route('POST', '/api/sessions/:id/undo', authed(async (req, res, params) => {
  core.undo(db, params.id);
  respond(res, params.id, 'hand');
}));

route('POST', '/api/sessions/:id/newshoe', authed(async (req, res, params) => {
  core.newShoe(db, params.id);
  respond(res, params.id, 'shoe');
}));

route('POST', '/api/sessions/:id/dealer', authed(async (req, res, params) => {
  core.dealerChanged(db, params.id);
  respond(res, params.id, 'hand');
}));

route('POST', '/api/sessions/:id/shuffle', authed(async (req, res, params) => {
  core.shuffled(db, params.id);
  respond(res, params.id, 'shoe');
}));

route('POST', '/api/sessions/:id/clear', authed(async (req, res, params) => {
  core.clearTable(db, params.id);
  respond(res, params.id, 'hand');
}));

route('POST', '/api/sessions/:id/demo', authed(async (req, res, params) => {
  core.loadDemo(db, params.id);
  respond(res, params.id, 'hand');
}));

// ---------- Plataforma: perfil ----------
route('GET', '/api/profile', authed(async (req, res) => {
  sendJson(res, 200, platform.getProfile(db, req.user));
}));
route('POST', '/api/profile', authed(async (req, res) => {
  const body = await readBody(req);
  sendJson(res, 200, platform.saveProfile(db, req.user, body));
}));

// ---------- Plataforma: comunidade ----------
route('GET', '/api/ranking', authed(async (req, res) => {
  sendJson(res, 200, { ranking: platform.ranking(db) });
}));
route('GET', '/api/live', authed(async (req, res) => {
  sendJson(res, 200, { tables: platform.liveTables(db) });
}));
// A vitrine ao vivo é SÓ PARA ASSISTIR. Três regras, aplicadas aqui:
//
//   1. Só leitura. Nenhuma rota de escrita aceita id de mesa alheia — a
//      guarda de dono em authed() barra antes de chegar no handler. Esta é a
//      única rota que atravessa contas, e ela é GET.
//   2. Só o passado. Sai o que já aconteceu: resultados, o desenho da mesa,
//      o placar e como terminou o último sinal já resolvido. NÃO sai a
//      recomendação para a próxima mão. Essa é o trabalho de quem está na
//      mesa, e entregá-la de graça a quem só observa transformaria a vitrine
//      num atalho para copiar o sinal alheio.
//   3. Só enquanto está viva. Mesa parada há mais de duas horas sai do ar;
//      a vitrine não é um arquivo público das mesas de todo mundo.
const LIVE_WINDOW_MS = 2 * 60 * 60 * 1000;
const LIVE_HANDS = 60;

route('GET', '/api/live/:id', authed(async (req, res, params) => {
  const pres = db.prepare('SELECT * FROM plat_presence WHERE session_id = ?').get(params.id);
  if (!pres) return sendJson(res, 404, { error: 'Mesa não está sendo compartilhada ao vivo' });
  if (Date.now() - new Date(pres.updated_at).getTime() > LIVE_WINDOW_MS) {
    return sendJson(res, 404, { error: 'Mesa sem atividade recente' });
  }

  const hands = core.loadHands(db, params.id).map(h => h.r);
  const recent = hands.slice(-LIVE_HANDS);
  const count = r => hands.filter(x => x === r).length;

  // Placar de quem assiste: quantas o sinal daquela mesa acertou e errou,
  // contando só mãos já resolvidas.
  const score = db.prepare(`
    SELECT SUM(CASE WHEN status = 'ACERTO' THEN 1 ELSE 0 END) hits,
           SUM(CASE WHEN status = 'ERRO'   THEN 1 ELSE 0 END) misses
    FROM plat_activity WHERE session_id = ? AND mode = 'bot'
  `).get(params.id);
  const hits = (score && score.hits) || 0;
  const misses = (score && score.misses) || 0;

  const prof = platform.getProfile(db, pres.user);
  sendJson(res, 200, {
    sessionId: params.id,
    displayName: prof.displayName,
    label: pres.label,
    hands: recent,
    totals: { b: count('B'), p: count('P'), t: count('T'), all: hands.length },
    // Resultado do último sinal que JÁ saiu — passado, não previsão.
    last: { signal: pres.last_signal, result: pres.last_result, status: pres.last_status },
    score: { hits, misses, accuracy: (hits + misses) ? hits / (hits + misses) : null },
    updatedAt: pres.updated_at
  });
}));

// ---------- Administração ----------
route('GET', '/api/admin/overview', adminOnly(async (req, res) => {
  sendJson(res, 200, {
    flags: platform.listFlags(db, false),
    users: authMod.listUsers().map(u => Object.assign(u, { profile: platform.getProfile(db, u.user) })),
    ranking: platform.ranking(db)
  });
}));
route('POST', '/api/admin/flags/:id/review', adminOnly(async (req, res, params) => {
  sendJson(res, 200, platform.reviewFlag(db, Number(params.id)));
}));
route('POST', '/api/admin/flags/:id/purge', adminOnly(async (req, res, params) => {
  const flag = db.prepare('SELECT * FROM plat_flags WHERE id = ?').get(Number(params.id));
  if (!flag) return sendJson(res, 404, { error: 'Alerta não encontrado' });
  sendJson(res, 200, platform.purgeSession(db, flag.session_id, flag.id));
}));
route('GET', '/api/admin/logs/:user', adminOnly(async (req, res, params, query) => {
  sendJson(res, 200, { user: params.user, blocks: platform.userBlocks(db, params.user, Number(query.get('limit')) || 200) });
}));

// ---------- Ingestão (coletor externo) ----------
// Máquina para máquina, fora de /api/sessions/ (não passa pela guarda de
// dono). A chave e a validação ficam em src/ingest.js.
ingest.configure({ token: INGEST_TOKEN, autoUser: INGEST_AUTO_USER, sendJson, onChange: (sid, tipo) => publish(sid, tipo) });
function ingestRoute(method, pattern, fn) {
  route(method, pattern, ingest.ingestOnly(async (req, res) => {
    const body = method === 'POST' ? await readBody(req) : null;
    const out = fn(body);
    sendJson(res, out.status, out.body);
  }));
}
ingestRoute('POST', '/api/ingest/hand', b => ingest.aplicarMao(db, b));
ingestRoute('POST', '/api/ingest/batch', b => ingest.aplicarLote(db, b));
ingestRoute('POST', '/api/ingest/hand/correct', b => ingest.corrigir(db, b));
ingestRoute('POST', '/api/ingest/hand/cancel', b => ingest.cancelar(db, b));
ingestRoute('POST', '/api/ingest/shoe', b => ingest.trocarSapato(db, b));
ingestRoute('POST', '/api/ingest/health', b => ingest.registrarSaude(db, b));
ingestRoute('GET', '/api/ingest/state', () => ingest.estadoColeta(db));
ingestRoute('GET', '/api/ingest/mapping', () => ingest.mapeamento(db));

// Administração da coleta: mapear mesa real → mesa do site, ver saúde e eventos.
route('GET', '/api/admin/ingest', adminOnly(async (req, res) => {
  sendJson(res, 200, ingest.painelAdmin(db));
}));
route('POST', '/api/admin/ingest', adminOnly(async (req, res) => {
  sendJson(res, 200, ingest.salvarMapeamento(db, await readBody(req)));
}));

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;
    if (pathname.startsWith('/api/')) {
      const match = matchRoute(req.method, pathname);
      if (!match) return sendJson(res, 404, { error: 'Rota não encontrada' });
      await match.handler(req, res, match.params, url.searchParams);
      return;
    }
    serveStatic(req, res, pathname);
  } catch (err) {
    if (err instanceof core.HttpError) return sendJson(res, err.status, { ok: false, error: err.message });
    console.error(err);
    sendJson(res, 500, { error: 'Erro interno do servidor' });
  }
});

server.listen(PORT, () => {
  console.log(`Baccarat Sinal v4 rodando em http://localhost:${PORT}`);
  console.log(`Banco de dados: ${DB_PATH}`);
});

module.exports = { server };
