'use strict';
// Testes do bot único e da mesa. Rodar: node tests/bot.test.js
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bacc-bot-test-'));
process.env.DATA_DIR = tmp;

const { db } = require('../src/db');
const table = require('../src/table');
table.migrate(db);
const bot = require('../src/bot');
const ref = require('../src/bot/reference');
const { honest, markov } = require('./backtest');

const results = [];
function assert(cond, msg) { results.push(!!cond); console.log((cond ? '  ok   ' : '  FALHOU ') + msg); }
const H = s => s.split('').map((r, i) => ({ n: i + 1, r, shoeId: 1 }));
function makeSession(id) {
  db.prepare('INSERT INTO sessions (id, label, created_by, created_at) VALUES (?, ?, ?, ?)').run(id, 'Mesa ' + id, 'test', new Date().toISOString());
  return id;
}

console.log('Referência (regras do jogo)');
assert(Object.keys(ref.STATE_PRIOR).length === 36 && ref.REF_HANDS === 100000000, 'tabela de 36 situações medida em 100 mi de mãos');
assert(Math.abs(ref.STATE_PRIOR.inicio[0] - 0.5068) < 0.002, 'começo de mesa: Banker ≈ 50,68%');
assert(ref.TIE_PAYOUT_BREAKEVEN > 0.11 && ref.TIE_PAYOUT_BREAKEVEN < 0.112, 'Tie só compensa acima de 11,1%');

console.log('Decisão');
const d0 = bot.decide(H('BP'));
assert(d0.signal === 'N' && d0.action === 'aguardando', 'menos de 3 mãos: aguardando');
const surf = bot.decide(H('BBBBBBPBBBBBPPBBBBBB'));
assert(surf.signal === 'B' && surf.tier.label === 'FORTE', 'mesa puxando Banker com ritmo de repetição: Banker FORTE');
assert(surf.p > 0.5 && surf.ev != null, 'sinal traz chance e valor esperado');
const chop = bot.decide(H('BPBPBPBPBPBPBPBPBPBPBPBP'));
assert(chop.signal === 'B' && /alternar/.test(chop.reason), 'xadrez longo terminando em P: aposta B, motivo cita a alternância');
const chopP = bot.decide(H('PBPBPBPBPBPBPBPBPBPBPBPB'));
assert(chopP.signal === 'P', 'o mesmo xadrez terminando em B: aposta Player (sem vício em Banker)');
assert(bot.decide(H('BBBBBBPBBBBBPPBBBBBB')).tie.pct < ref.TIE_PAYOUT_BREAKEVEN, 'empate nunca vira sinal de aposta');

let weak = 0, sides = { B: 0, P: 0 }, bets = 0, hands = 0;
for (let s = 0; s < 40; s++) {
  const seq = honest(70), h = [];
  for (const r of seq) {
    if (h.length >= 3) {
      const d = bot.decide(h); hands++;
      if (d.signal !== 'N') { bets++; sides[d.signal]++; if (d.p <= 0.5) weak++; }
    }
    h.push({ n: h.length + 1, r, shoeId: 1 });
  }
}
assert(weak === 0, 'nunca aponta um lado com 50% ou menos de chance');
assert(bets / hands < 0.12, `sapato honesto: aposta pouco (${(bets / hands * 100).toFixed(1)}% das mãos)`);
assert(sides.P > 0 && sides.B > 0, `aposta nos dois lados (${sides.B} B / ${sides.P} P)`);

let pBets = 0, pAll = 0;
for (let s = 0; s < 40; s++) {
  const seq = markov(70, { pB: 0.42 }), h = [];
  for (const r of seq) { if (h.length >= 3) { const d = bot.decide(h); if (d.signal !== 'N') { pAll++; if (d.signal === 'P') pBets++; } } h.push({ n: h.length + 1, r, shoeId: 1 }); }
}
assert(pAll > 100 && pBets / pAll > 0.8, `mesa puxando Player: o bot segue o Player (${pBets}/${pAll})`);

console.log('Disciplina');
const recent = [{ hand_n: 10, status: 'ERRO' }, { hand_n: 11, status: 'NEUTRO' }, { hand_n: 12, status: 'ERRO' }, { hand_n: 13, status: 'ERRO' }];
assert(bot.discipline(recent, 14).paused === true, '3 erros seguidos: pausa');
assert(bot.discipline(recent, 16).paused === false, 'a pausa acaba depois de 3 mãos');
assert(bot.discipline(recent.concat([{ hand_n: 14, status: 'ACERTO' }]), 15).paused === false, 'um acerto zera a sequência de erros');
const paused = bot.decide(H('BBBBBBPBBBBBPPBBBBBB'), { recent: recent.map(r => Object.assign({}, r, { hand_n: r.hand_n + 7 })) });
assert(paused.signal === 'N' && paused.action === 'pausa', 'durante a pausa o bot não aposta');

console.log('Mesa');
const s1 = makeSession('m1');
for (const r of 'BBBBBBPBBBBBPPBBBBBB') table.applyNewHand(db, s1, r);
let st = table.fullState(db, s1);
assert(st.session.hands === 20 && st.pending.signal === 'B', 'mesa grava as mãos e devolve o sinal');
assert(st.stats.total > 0 && /%$/.test(st.stats.bankerRate), 'placar mede o bot e o "Sempre Banca"');
table.applyNewHand(db, s1, 'B');
assert(db.prepare('SELECT status FROM signals_log WHERE session_id = ? ORDER BY id DESC LIMIT 1').get(s1).status === 'ACERTO', 'o sinal pendente é avaliado contra o resultado real');
table.undo(db, s1);
assert(table.fullState(db, s1).session.hands === 20 && db.prepare('SELECT COUNT(*) c FROM signals_log WHERE session_id = ?').get(s1).c === 19, 'desfazer remove a mão e a avaliação dela');
table.newShoe(db, s1);
st = table.fullState(db, s1);
assert(st.session.shoeHands === 0 && st.pending.action === 'aguardando', 'sapato novo: a leitura recomeça do zero');

console.log('Sem padrões de outras mesas');
const s2 = makeSession('m2');
const before = bot.decide(H('BPPB')).pB;
for (const r of 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBB') table.applyNewHand(db, s2, r);
const s3 = makeSession('m3');
for (const r of 'BPPB') table.applyNewHand(db, s3, r);
assert(Math.abs(table.fullState(db, s3).pending.pB - before) < 1e-12, 'o que acontece numa mesa não muda o sinal de outra');
const legacy = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('event_stats','ngram_stats','state_stats')").all();
assert(legacy.length === 0, 'banco novo nem cria as tabelas de padrões antigas');

console.log('Sequência, demonstração e relatório');
const s4 = makeSession('m4');
const bad = table.applySequence(db, s4, 'B X P');
assert(bad.invalid.length === 1 && table.fullState(db, s4).session.hands === 0, 'sequência com erro não grava nada');
table.applySequence(db, s4, 'b, p, t, banker player');
assert(table.fullState(db, s4).session.hands === 5, 'sequência aceita vírgula, minúscula e nome por extenso');
table.loadDemo(db, s4);
assert(db.prepare('SELECT COUNT(*) c FROM hands WHERE session_id = ? AND learned = 1').get(s4).c === 0, 'demonstração não conta como mão real');
const rep = table.generateReport(db, s4);
assert(/RELATÓRIO/.test(rep) && /HISTÓRICO/.test(rep) && !/BANCO DE PADRÕES/.test(rep), 'relatório sem banco de padrões');
const logs = table.sessionLogs(db, s4, 'bets', 50);
assert(logs.rows.every(r => r.status !== 'NEUTRO'), 'filtro "apostas" mostra só mãos apostadas');

fs.rmSync(tmp, { recursive: true, force: true });
const ok = results.filter(Boolean).length;
console.log(`\n${ok}/${results.length} testes do bot passaram.`);
process.exit(ok === results.length ? 0 : 1);
