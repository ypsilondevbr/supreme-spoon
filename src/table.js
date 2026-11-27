'use strict';
// ================== MESA — mãos, sinais e relatórios ==================
// Sem estado em memória: cada requisição recalcula o sinal a partir das mãos
// da mesa no SQLite. O bot (src/bot) só vê as mãos DESTA mesa.

const ref = require('./bot/reference');
const bot = require('./bot');
const { pct } = ref;

function nowIso() { return new Date().toISOString(); }

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// Transação reentrante: a de fora usa BEGIN, as de dentro viram SAVEPOINT.
// Assim o lote da ingestão (tudo ou nada) pode chamar applyNewHand várias vezes.
let txDepth = 0;
function tx(db, fn) {
  const sp = 'sp' + txDepth;
  db.exec(txDepth ? `SAVEPOINT ${sp}` : 'BEGIN');
  txDepth++;
  try {
    const out = fn();
    txDepth--;
    db.exec(txDepth ? `RELEASE ${sp}` : 'COMMIT');
    return out;
  } catch (e) {
    txDepth--;
    if (txDepth) { db.exec(`ROLLBACK TO ${sp}`); db.exec(`RELEASE ${sp}`); } else db.exec('ROLLBACK');
    throw e;
  }
}

function loadSessionMeta(db, sessionId) {
  const row = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId);
  if (!row) throw new HttpError(404, 'Mesa não encontrada');
  return row;
}

// Sequência ativa da mesa: só mãos 'completed'. Uma correção ocupa o lugar da
// mão original (ordena pelo n da primeira mão da cadeia), sem renumerar nada.
// Mãos 'corrected' e 'cancelled' ficam gravadas, mas fora da sequência.
const HAND_COLS = `id, n, result as r, ts, shoe_id as shoeId, learned, round_id, cards_banker, cards_player,
  total_banker, total_player, third_card_banker, third_card_player, observed_at, result_at, status, correction_of, source`;
function loadHands(db, sessionId) {
  const rows = db.prepare(`SELECT ${HAND_COLS} FROM hands WHERE session_id = ? ORDER BY n ASC`).all(sessionId);
  // pos = n da mão original da cadeia: é a chave usada em signals_log.hand_n.
  if (!rows.some(h => h.status !== 'completed')) { for (const h of rows) h.pos = h.n; return rows; }
  const byId = new Map(rows.map(h => [h.id, h]));
  const pos = h => { let x = h; while (x.correction_of && byId.has(x.correction_of)) x = byId.get(x.correction_of); return x.n; };
  return rows.filter(h => h.status === 'completed')
    .map(h => { h.pos = pos(h); return h; }).sort((a, b) => a.pos - b.pos || a.n - b.n);
}
function nextN(db, sessionId) {
  return db.prepare('SELECT COALESCE(MAX(n), 0) + 1 m FROM hands WHERE session_id = ?').get(sessionId).m;
}
function evalStatus(signal, r) { return signal === 'N' || !signal ? 'NEUTRO' : r === 'T' ? 'PUSH' : (r === signal ? 'ACERTO' : 'ERRO'); }

function recentSignals(db, sessionId) {
  return db.prepare('SELECT hand_n, status FROM signals_log WHERE session_id = ? ORDER BY hand_n DESC LIMIT 30').all(sessionId).reverse();
}

function norm(r) {
  if (!r) return null;
  const s = String(r).trim().toUpperCase();
  if (['B', 'BANKER', 'BANCA', 'BANQUEIRO'].includes(s)) return 'B';
  if (['P', 'PLAYER', 'JOGADOR'].includes(s)) return 'P';
  if (['T', 'TIE', 'EMPATE'].includes(s)) return 'T';
  return null;
}

// O sinal é calculado só com as mãos vigentes do sapato atual: depois de
// "Novo sapato" ou "Embaralhou" a leitura recomeça do zero, e mãos
// corrigidas (a original) ou canceladas nunca entram.
function currentShoeHands(hands, meta) {
  return hands.filter(h => h.shoeId === meta.shoe_id && (!h.status || h.status === 'completed'));
}

function signalFor(db, sessionId, meta, hands) {
  return bot.decide(currentShoeHands(hands, meta), { shoeId: meta.shoe_id, recent: recentSignals(db, sessionId) });
}

// Mão vigente (completed) de uma rodada. A correção mantém o round_id: o
// índice único é parcial e só olha as completed.
function completedOfRound(db, sessionId, roundId) {
  return db.prepare("SELECT * FROM hands WHERE session_id = ? AND round_id = ? AND status = 'completed'").get(sessionId, String(roundId)) || null;
}

// Reavalia o sinal que tinha sido conferido contra uma mão: a linha de
// signals_log fica na posição (pos) da mão anterior na sequência vigente.
// r = null apaga a avaliação (mão cancelada).
function reevaluate(db, sessionId, prevPos, r) {
  if (prevPos == null) return;
  const row = db.prepare('SELECT id, signal, alt_signal FROM signals_log WHERE session_id = ? AND hand_n = ?').get(sessionId, prevPos);
  if (!row) return;
  if (r == null) { db.prepare('DELETE FROM signals_log WHERE id = ?').run(row.id); return; }
  db.prepare('UPDATE signals_log SET real_result = ?, status = ?, alt_status = ? WHERE id = ?')
    .run(r, evalStatus(row.signal, r), evalStatus(row.alt_signal, r), row.id);
}
function prevActivePos(db, sessionId, handId) {
  const seq = loadHands(db, sessionId);
  const i = seq.findIndex(h => h.id === handId);
  return i > 0 ? seq[i - 1].pos : null;
}

function insertHand(db, sessionId, n, r, shoeId, real, m) {
  const info = db.prepare(`INSERT INTO hands (session_id, n, result, shoe_id, ts, learned, round_id, cards_banker, cards_player,
      total_banker, total_player, third_card_banker, third_card_player, observed_at, result_at, status, correction_of, source, source_reference)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?)`).run(
    sessionId, n, r, shoeId, nowIso(), real ? 1 : 0, m.round_id == null ? null : String(m.round_id),
    m.cards_banker ? JSON.stringify(m.cards_banker) : null, m.cards_player ? JSON.stringify(m.cards_player) : null,
    m.total_banker == null ? null : m.total_banker, m.total_player == null ? null : m.total_player,
    m.third_card_banker ? 1 : 0, m.third_card_player ? 1 : 0, m.observed_at || null, m.result_at || null,
    m.correction_of == null ? null : m.correction_of, m.source || null, m.source_reference || null);
  return Number(info.lastInsertRowid);
}

// Grava uma mão. Toda gravação do site passa por aqui (botões, sequência,
// demonstração e coleta), dentro de uma transação.
//
// opts.meta (coleta): round_id, cartas, totais, terceira carta, horários,
// source, source_reference, correction_of. O bot só recebe o resultado.
//   - com round_id: idempotente. Mesma rodada e mesmo resultado → created:false;
//     resultado diferente → HttpError 409 (e.conflict = true).
//   - com correction_of (id da mão original, já marcada 'corrected' pelo
//     chamador na mesma transação): a nova linha herda o sapato da original,
//     ocupa o lugar dela na sequência e a avaliação do sinal é refeita — não
//     nasce avaliação nova, porque o sinal pendente é o da PRÓXIMA mão.
// opts.semSinal: não cria avaliação de sinal (mãos repostas depois do fato).
// Nunca renumera: n novo é sempre MAX(n)+1.
function applyNewHand(db, sessionId, rawResult, opts = {}) {
  const r = norm(rawResult);
  if (!r) throw new HttpError(400, 'Resultado inválido: use B, P ou T');
  const real = opts.learn !== false;
  const m = opts.meta || {};
  return tx(db, () => {
    const meta = loadSessionMeta(db, sessionId);

    if (m.correction_of != null) {
      const orig = db.prepare('SELECT * FROM hands WHERE id = ? AND session_id = ?').get(m.correction_of, sessionId);
      if (!orig) throw new HttpError(404, 'Mão original não encontrada');
      const n = nextN(db, sessionId);
      const id = insertHand(db, sessionId, n, r, orig.shoe_id, orig.learned, Object.assign({}, m, {
        round_id: m.round_id != null ? m.round_id : orig.round_id,
        observed_at: m.observed_at || orig.observed_at, source: m.source || orig.source
      }));
      reevaluate(db, sessionId, prevActivePos(db, sessionId, id), r);
      return { created: true, id, n };
    }

    if (m.round_id != null) {
      const cur = completedOfRound(db, sessionId, m.round_id);
      if (cur) {
        if (cur.result === r) return { created: false, id: cur.id, n: cur.n };
        const e = new HttpError(409, 'Rodada já gravada com outro resultado'); e.conflict = true; throw e;
      }
    }

    const hands = loadHands(db, sessionId);
    // opts.semSinal: mão reposta depois do fato (colocar tudo / backfill). O
    // bot não deu sinal para ela na hora, então nenhuma avaliação é criada.
    if (hands.length && !opts.semSinal) {
      const d = signalFor(db, sessionId, meta, hands);
      const cs = d.classic.side;
      db.prepare(`INSERT INTO signals_log (session_id, hand_n, signal, conf, conf_label, reason, contrib_json, real_result, status, ts,
          alt_signal, alt_status, alt_reason, tie_pct, p_signal, tier, alt_p, alt_tier)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        sessionId, hands[hands.length - 1].pos, d.signal, d.action, d.title, d.reason,
        JSON.stringify({ lean: d.lean || null, edge: d.edge == null ? null : d.edge }), r, evalStatus(d.signal, r), nowIso(),
        cs || 'N', evalStatus(cs === 'B' || cs === 'P' ? cs : 'N', r), d.classic.label, d.tie.pct,
        d.p == null ? null : d.p, d.signal !== 'N' && d.tier ? d.tier.key : null, d.classic.p == null ? null : d.classic.p, null);
    }
    const n = nextN(db, sessionId);
    const id = insertHand(db, sessionId, n, r, meta.shoe_id, real, m);
    return { created: true, id, n };
  });
}

function undo(db, sessionId) {
  tx(db, () => {
    const hands = loadHands(db, sessionId);
    if (!hands.length) throw new HttpError(400, 'Nada para desfazer');
    const last = hands[hands.length - 1];
    if (last.round_id || last.correction_of || last.source) throw new HttpError(409, 'A última mão veio da coleta automática; use correção ou cancelamento');
    db.prepare('DELETE FROM hands WHERE id = ?').run(last.id);
    const prev = hands.length > 1 ? hands[hands.length - 2].pos : null;
    if (prev != null) db.prepare('DELETE FROM signals_log WHERE session_id = ? AND hand_n = ?').run(sessionId, prev);
  });
}

function logTableEvent(db, sessionId, type, label) {
  const n = db.prepare('SELECT COUNT(*) c FROM hands WHERE session_id = ?').get(sessionId).c;
  db.prepare('INSERT INTO table_events (session_id, hand_n, type, label, ts) VALUES (?, ?, ?, ?, ?)').run(sessionId, n, type, label, nowIso());
}

function newShoe(db, sessionId) {
  const meta = loadSessionMeta(db, sessionId);
  const shoeId = meta.shoe_id + 1;
  db.prepare('UPDATE sessions SET shoe_id = ? WHERE id = ?').run(shoeId, sessionId);
  logTableEvent(db, sessionId, 'NEW_SHOE', 'Sapato novo #' + String(shoeId).padStart(2, '0'));
}

function dealerChanged(db, sessionId) {
  const n = loadHands(db, sessionId).length;
  db.prepare('UPDATE sessions SET last_dealer_change_n = ? WHERE id = ?').run(n, sessionId);
  logTableEvent(db, sessionId, 'DEALER_CHANGED', 'Dealer trocou');
}

function shuffled(db, sessionId) {
  const meta = loadSessionMeta(db, sessionId);
  const n = loadHands(db, sessionId).length;
  const shoeId = meta.shoe_id + 1;
  db.prepare('UPDATE sessions SET last_shuffle_n = ?, shoe_id = ? WHERE id = ?').run(n, shoeId, sessionId);
  logTableEvent(db, sessionId, 'SHUFFLE', 'Embaralhou (sapato #' + String(shoeId).padStart(2, '0') + ')');
}

function clearTable(db, sessionId) {
  loadSessionMeta(db, sessionId);
  tx(db, () => {
    for (const t of ['hands', 'signals_log', 'table_events']) db.prepare(`DELETE FROM ${t} WHERE session_id = ?`).run(sessionId);
    db.prepare('UPDATE sessions SET shoe_id = 1, last_dealer_change_n = 0, last_shuffle_n = 0 WHERE id = ?').run(sessionId);
  });
}

const DEMO_SEQUENCE = 'B P B B P P B T B B B P P B P B B T P B B P T B P P B B P T B B B B P B B B P B B P P B B T B P B B B'.split(' ');

// Demonstração: mãos inventadas, marcadas como não reais (fora do ranking).
function loadDemo(db, sessionId) {
  clearTable(db, sessionId);
  for (const r of DEMO_SEQUENCE) applyNewHand(db, sessionId, r, { learn: false });
}

function applySequence(db, sessionId, text) {
  const parts = String(text || '').replace(/[\s,\-;/]+/g, ' ').trim().split(' ').filter(Boolean);
  const invalid = parts.filter(p => !norm(p));
  if (invalid.length) return { applied: 0, invalid };
  for (const p of parts) applyNewHand(db, sessionId, norm(p));
  return { applied: parts.length, invalid: [] };
}

// ---- Teste de aleatoriedade da mesa (qui-quadrado contra a regra do jogo) ----
function erf(x) {
  const s = x < 0 ? -1 : 1; x = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * x);
  return s * (1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x));
}
function randomness(hands) {
  const m = ref.mains(hands);
  if (m.length < 30) return null;
  const b = m.filter(x => x.r === 'B').length, n = m.length;
  const exp = n * ref.BANKER_BASELINE;
  const z = (b - exp) / Math.sqrt(n * ref.BANKER_BASELINE * (1 - ref.BANKER_BASELINE));
  const confidence = erf(Math.abs(z) / Math.SQRT2) * 100;
  const result = confidence >= 95 ? (z > 0 ? 'bias_banker' : 'bias_player') : 'normal';
  return { hands: n, b, p: n - b, bPct: (b / n * 100).toFixed(1).replace('.', ',') + '%', z, result, confidence: confidence.toFixed(1).replace('.', ',') + '%' };
}

// ---- Placar ----
function sessionRates(db, sessionId) {
  const row = db.prepare(`SELECT
      SUM(status='ACERTO') ok, SUM(status='ERRO') err, SUM(status='PUSH') push,
      SUM(real_result='B') bw, SUM(real_result IN ('B','P')) bp,
      SUM(alt_status='ACERTO') aok, SUM(alt_status='ERRO') aerr,
      SUM(CASE WHEN status='ACERTO' AND signal='B' THEN 0.95 WHEN status='ACERTO' THEN 1 WHEN status='ERRO' THEN -1 ELSE 0 END) units,
      SUM(tier='alta' AND status='ACERTO') fok, SUM(tier='alta' AND status IN ('ACERTO','ERRO')) fn
    FROM signals_log WHERE session_id = ?`).get(sessionId);
  const ok = row.ok || 0, err = row.err || 0, total = ok + err;
  const aok = row.aok || 0, an = aok + (row.aerr || 0);
  const f = (a, n) => n ? (a / n * 100).toFixed(1).replace('.', ',') + '%' : '—';
  return {
    ok, err, push: row.push || 0, total, rate: f(ok, total), rateNum: total ? ok / total : null,
    bankerRate: f(row.bw || 0, row.bp || 0), classicRate: f(aok, an),
    units: Math.round((row.units || 0) * 100) / 100,
    forteRate: f(row.fok || 0, row.fn || 0), forteN: row.fn || 0
  };
}

function buildRoad(hands) {
  const cols = [];
  let cur = null, lastM = null;
  for (const x of hands) {
    if (x.r === 'T') { if (cur && cur.cells.length) cur.cells[cur.cells.length - 1].ties++; continue; }
    if (x.r !== lastM) { cur = { r: x.r, cells: [] }; cols.push(cur); lastM = x.r; }
    cur.cells.push({ r: x.r, ties: 0, n: x.n, cb: parseCards(x.cards_banker), cp: parseCards(x.cards_player), tb: x.total_banker, tp: x.total_player });
  }
  return cols;
}

function parseCards(s) { if (!s) return null; try { return JSON.parse(s); } catch (e) { return null; } }

function counts(hands) {
  const total = hands.length;
  const c = r => hands.filter(x => x.r === r).length;
  const cB = c('B'), cP = c('P'), cT = c('T');
  const p = n => total ? Math.round(n / total * 100) : 0;
  return { total, cB, cP, cT, pctB: p(cB), pctP: p(cP), pctT: p(cT) };
}

function fullState(db, sessionId) {
  const meta = loadSessionMeta(db, sessionId);
  const hands = loadHands(db, sessionId);
  const shoe = currentShoeHands(hands, meta);
  const decision = signalFor(db, sessionId, meta, hands);
  const st = ref.streakInfo(ref.mains(hands));
  const recentLog = db.prepare('SELECT hand_n, signal, real_result, status, tier FROM signals_log WHERE session_id = ? ORDER BY hand_n DESC LIMIT 48').all(sessionId).reverse();
  // Últimas mãos com cartas e com o resultado do sinal conferido contra cada uma.
  const evalByPrev = new Map(db.prepare('SELECT hand_n, status FROM signals_log WHERE session_id = ? ORDER BY hand_n DESC LIMIT 200').all(sessionId).map(x => [x.hand_n, x.status]));
  const tail = hands.slice(-40);
  const off = hands.length - tail.length;
  const recentHands = tail.map((h, i) => {
    const prev = off + i > 0 ? hands[off + i - 1].pos : null;
    return { n: h.n, r: h.r, round_id: h.round_id, cards_banker: parseCards(h.cards_banker), cards_player: parseCards(h.cards_player),
      total_banker: h.total_banker, total_player: h.total_player, corrected: !!h.correction_of, result_at: h.result_at,
      signal: prev == null ? null : evalByPrev.get(prev) || null };
  });
  return {
    session: {
      id: meta.id, label: meta.label, shoeId: meta.shoe_id, hands: hands.length, shoeHands: shoe.length,
      streak: st.r ? `${st.r}×${st.len}` : '—'
    },
    pending: decision,
    road: buildRoad(hands.slice(-150)),
    counts: counts(hands),
    shoeCounts: counts(shoe),
    stats: sessionRates(db, sessionId),
    randomness: randomness(shoe),
    // Cartas já vistas no sapato atual (8 baralhos = 416). Mãos sem cartas
    // (manuais ou backfill) contam à parte.
    shoeCards: shoe.reduce((acc, h) => {
      const n = (parseCards(h.cards_banker) || []).length + (parseCards(h.cards_player) || []).length;
      if (n) acc.seen += n; else acc.handsWithout++;
      return acc;
    }, { seen: 0, handsWithout: 0, total: 416 }),
    recent: recentLog,
    hands: recentHands,
    lastHandAt: hands.length ? hands[hands.length - 1].ts : null,
    events: db.prepare('SELECT hand_n, type, label, ts FROM table_events WHERE session_id = ? ORDER BY id DESC LIMIT 10').all(sessionId)
  };
}

function sessionLogs(db, sessionId, filter, limit) {
  let where = 'session_id = ?';
  if (filter === 'err') where += ` AND status = 'ERRO'`;
  else if (filter === 'ok') where += ` AND status = 'ACERTO'`;
  else if (filter === 'bets') where += ` AND status IN ('ACERTO','ERRO','PUSH')`;
  const rows = db.prepare(`SELECT hand_n, ts, signal, conf, conf_label, reason, real_result, status, tier, p_signal, tie_pct, alt_signal, alt_status
    FROM signals_log WHERE ${where} ORDER BY id DESC LIMIT ?`).all(sessionId, limit || 200);
  return Object.assign({ rows }, sessionRates(db, sessionId));
}

const SIGNAL_LABEL = { B: 'BANKER', P: 'PLAYER', T: 'TIE', N: '—' };
function pad(s, len) { s = String(s == null ? '—' : s); return s.length >= len ? s + ' ' : s + ' '.repeat(len - s.length); }
function fmtTime(iso) {
  try { return new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'America/Sao_Paulo' }); }
  catch (e) { return iso; }
}

function generateReport(db, sessionId) {
  const s = fullState(db, sessionId);
  const d = s.pending, r = s.stats;
  const logs = db.prepare('SELECT * FROM signals_log WHERE session_id = ? ORDER BY id ASC').all(sessionId);
  const L = [];
  L.push(`=== BACCARAT SINAL v4 — RELATÓRIO · ${s.session.label} ===`);
  L.push(`Gerado em ${new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}`);
  L.push(`Mãos: ${s.session.hands} · sapato #${String(s.session.shoeId).padStart(2, '0')} (${s.session.shoeHands} mãos) · sequência atual ${s.session.streak}`);
  L.push(`Apostas do bot: ${r.total} · acerto ${r.rate} (${r.ok}/${r.total}, ${r.push} empates) · saldo ${r.units >= 0 ? '+' : ''}${r.units} unidades`);
  L.push(`Sinais FORTES: ${r.forteRate} (${r.forteN}) · Leitura clássica: ${r.classicRate} · Sempre Banca: ${r.bankerRate}`);
  L.push(`Próxima mão: ${d.title} — ${d.reason}`);
  if (d.mind) {
    L.push(`Peso desta mesa na decisão: ${Math.round(d.mind.mesaTrust * 100)}%`);
    d.mind.experts.slice().sort((a, b) => b.weight - a.weight).forEach(e =>
      L.push('   ' + pad(e.label, 46) + pad(Math.round(e.weight * 100) + '%', 6) + 'B ' + pct(e.pB) + (e.hitRate != null ? ' · acertou ' + pct(e.hitRate) : '')));
  }
  const rv = s.randomness;
  L.push('Teste da mesa: ' + (rv ? `${rv.hands} mãos, Banker ${rv.bPct} → ${rv.result === 'normal' ? 'normal' : rv.result === 'bias_banker' ? 'viés para Banker' : 'viés para Player'} (confiança ${rv.confidence})` : 'precisa de 30 mãos no sapato'));
  L.push(`Empate: ${pct(d.tie.pct)} (o Tie só compensa acima de 11,1%)`);
  L.push('');
  L.push('--- HISTÓRICO ---');
  L.push(pad('#', 5) + pad('Hora', 10) + pad('Real', 6) + pad('Bot', 8) + pad('Nível', 9) + pad('Status', 8) + 'Motivo');
  if (!logs.length) L.push('(nenhuma mão avaliada ainda)');
  logs.slice(-300).forEach(l => L.push(pad('#' + l.hand_n, 5) + pad(fmtTime(l.ts), 10) + pad(l.real_result, 6) + pad(SIGNAL_LABEL[l.signal] || l.signal, 8)
    + pad(l.tier === 'alta' ? 'FORTE' : l.tier === 'media' ? 'MODERADO' : '—', 9) + pad(l.status, 8) + (l.reason || '')));
  L.push('');
  L.push('--- EVENTOS DA MESA ---');
  const ev = db.prepare('SELECT * FROM table_events WHERE session_id = ? ORDER BY id ASC').all(sessionId);
  if (!ev.length) L.push('(nenhum)');
  ev.forEach(e => L.push(`Mão #${e.hand_n}: ${e.label} (${fmtTime(e.ts)})`));
  return L.join('\n');
}

// Colunas novas em bancos antigos. Tabelas de padrões das versões antigas
// (event_stats, ngram_stats, state_stats, human_*) ficam no arquivo, intocadas
// e sem uso — o bot v4 não lê nenhuma delas.
function migrate(db) {
  // Colunas de hands (inclusive as da coleta) e o índice ux_hands_round.
  require('./db').ensureHandColumns(db);
  const sl = db.prepare('PRAGMA table_info(signals_log)').all().map(c => c.name);
  for (const [c, t] of [['alt_signal', 'TEXT'], ['alt_status', 'TEXT'], ['alt_reason', 'TEXT'], ['tie_pct', 'REAL'],
    ['p_signal', 'REAL'], ['tier', 'TEXT'], ['alt_p', 'REAL'], ['alt_tier', 'TEXT']]) {
    if (!sl.includes(c)) db.exec(`ALTER TABLE signals_log ADD COLUMN ${c} ${t}`);
  }
}

module.exports = {
  HttpError, norm, nowIso, migrate, loadSessionMeta, loadHands,
  applyNewHand, insertHand, nextN, completedOfRound, reevaluate, prevActivePos, currentShoeHands, tx, undo, newShoe, dealerChanged, shuffled, clearTable, loadDemo, applySequence,
  fullState, sessionLogs, sessionRates, generateReport, randomness, buildRoad, DEMO_SEQUENCE
};
