'use strict';
// ================== BOT ÚNICO — Speed Baccarat 1 (Pragmatic Play) ==================
//
// Junta os dois bots antigos num só:
//
//   MENTE   (antigo bot principal) — 9 especialistas que partem da referência
//           de 100 mi de mãos e ganham peso conforme acertam NESTA mesa.
//           Dá a chance de Banker para a próxima mão.
//   LEITOR  (antigo Bot Exclusivo) — teste estatístico de viés e de ritmo.
//           Segunda opinião independente.
//   DISCIPLINA (antigo Bot Exclusivo) — depois de 3 erros seguidos o bot
//           pausa 3 mãos. Não muda a matemática, protege a banca.
//
// O que o bot NÃO usa: nenhum padrão registrado por usuários. Nada de banco
// global de sequências, nada de estatística do site. Só as regras do jogo
// (referência) e as mãos da mesa atual. Cada mesa é lida do zero.
//
// Decisão (medida em backtest com sapatos de 8 baralhos e mesas com
// estrutura — tests/backtest.js):
//
//   deslocamento da Mente em relação à referência
//     < 0,8 pp        → FORA (a mesa não diz nada)
//     0,8 a 1,5 pp    → OBSERVAR (tendência fraca, mostrada mas sem aposta)
//     ≥ 1,5 pp e o Leitor concorda              → APOSTAR · FORTE
//     ≥ 3 pp mesmo sem o Leitor                 → APOSTAR · MODERADO
//     o resto                                   → OBSERVAR
//
// Exigir a segunda opinião cortou as apostas no sapato honesto de 6,7 para
// 2,8 por sapato (menos exposição à margem da casa) e subiu o retorno por
// aposta nas mesas com estrutura (xadrez 12% → 18%, viés 8% → 10%).

const ref = require('./reference');
const mind = require('./mind');
const { readTable } = require('./reader');

const MIN_READ_HANDS = 3;
const WATCH_EDGE = 0.008;
const BET_EDGE = 0.015;
const STRONG_EDGE = 0.03;
const LOSS_STREAK = 3;
const PAUSE_HANDS = 3;

const LEVEL = {
  forte:    { key: 'alta',  label: 'FORTE',    title: 'Sinal forte · Mente e Leitor concordam' },
  moderado: { key: 'media', label: 'MODERADO', title: 'Sinal moderado · só a Mente vê vantagem' },
  observar: { key: 'baixa', label: 'OBSERVAR', title: 'Tendência fraca · sem aposta' }
};
const NAME = { B: 'Banker', P: 'Player' };

// Valor esperado por unidade apostada, ignorando empates (empate devolve a aposta).
function evOf(side, p) { return side === 'B' ? p * ref.BANKER_PAYOUT - (1 - p) : p - (1 - p); }

// recent: sinais já avaliados nesta mesa, do mais antigo ao mais novo:
// [{ hand_n, status }] com status ACERTO | ERRO | PUSH | NEUTRO.
function discipline(recent, handN) {
  const bets = recent.filter(r => r.status === 'ACERTO' || r.status === 'ERRO');
  let streak = 0;
  for (let i = bets.length - 1; i >= 0 && bets[i].status === 'ERRO'; i--) streak++;
  if (streak < LOSS_STREAK) return { paused: false, errorStreak: streak };
  const lastErr = bets[bets.length - 1].hand_n;
  const left = PAUSE_HANDS - (handN - lastErr);
  return left > 0 ? { paused: true, errorStreak: streak, left } : { paused: false, errorStreak: streak };
}

function decide(hands, opts = {}) {
  const mainsArr = ref.mains(hands).map(h => h.r);
  const rd = ref.readRoad(mainsArr);
  const classic = ref.classicCall(rd);
  const tiePct = (ref.STATE_PRIOR[rd.state] || [0, ref.THEORY.T])[1];
  const base = {
    road: { state: rd.state, kind: rd.kind, label: ref.roadLabel(rd) },
    tie: { pct: tiePct, breakeven: ref.TIE_PAYOUT_BREAKEVEN },
    classic: { side: classic.side || 'N', label: classic.label }
  };

  if (mainsArr.length < MIN_READ_HANDS) {
    const falta = MIN_READ_HANDS - mainsArr.length;
    return Object.assign(base, {
      signal: 'N', action: 'aguardando', p: null, tier: null, ev: null,
      title: 'Aguardando mãos',
      reason: `Registre mais ${falta} resultado${falta > 1 ? 's' : ''} (Banker ou Player) para a leitura começar.`
    });
  }

  const m = mind.analyze(hands, { shoeId: opts.shoeId });
  const refB = m.experts[0].pB;
  const pB = m.pB;
  const edge = pB - refB;
  const lean = edge > 0 ? 'B' : 'P';
  const pLean = lean === 'B' ? pB : 1 - pB;
  const reader = readTable(mainsArr);
  const disc = discipline(opts.recent || [], hands.length ? hands[hands.length - 1].n : 0);

  const out = Object.assign(base, {
    pB, edge, lean, p: pLean, ev: evOf(lean, pLean),
    mind: {
      pB, ref: refB, mesaTrust: m.mesaTrust,
      top: m.top ? { label: m.top.label, weight: m.top.weight } : null,
      experts: m.experts.map(e => ({ id: e.id, label: e.label, weight: e.weight, pB: e.pB, evidence: e.evidence, hitRate: e.hitRate }))
    },
    reader: {
      ready: reader.ready, side: reader.side, pB: reader.pB, reasons: reader.reasons,
      bias: reader.bias && { share: reader.bias.share, z: reader.bias.z, significant: reader.bias.significant, n: reader.bias.n },
      rhythm: reader.rhythm && { rate: reader.rhythm.rate, z: reader.rhythm.z, significant: reader.rhythm.significant, n: reader.rhythm.t }
    },
    discipline: disc
  });
  if (classic.side === 'B' || classic.side === 'P') base.classic.p = classic.side === 'B' ? pB : 1 - pB;

  const why = m.top && m.mesaTrust >= 0.15 ? `${m.top.label} (${Math.round(m.top.weight * 100)}% do peso)` : 'leitura ainda leve';
  const readerNote = reader.side === lean ? ' O Leitor confirma: ' + reader.reasons.join('; ') + '.'
    : reader.side ? ` O Leitor discorda (vê ${NAME[reader.side]}).` : '';

  if (Math.abs(edge) < WATCH_EDGE) {
    return Object.assign(out, {
      signal: 'N', action: 'fora', tier: null,
      title: 'Fora desta mão',
      reason: `${base.road.label}: a mesa não muda a chance (${ref.pct(pB)} de Banker contra ${ref.pct(refB)} da referência). Sem vantagem, o bot não aposta.`
    });
  }
  if (Math.abs(edge) < BET_EDGE || (reader.side !== lean && Math.abs(edge) < STRONG_EDGE)) {
    return Object.assign(out, {
      signal: 'N', action: 'observar', tier: LEVEL.observar,
      title: `Observar · tendência ${NAME[lean]}`,
      reason: `${base.road.label}: ${why} puxa para ${NAME[lean]} (${ref.pct(pLean)}), mas ${Math.abs(edge) < BET_EDGE ? 'o deslocamento ainda é pequeno para apostar' : 'sem a confirmação do Leitor o bot só observa'}.${readerNote}`
    });
  }
  if (disc.paused) {
    return Object.assign(out, {
      signal: 'N', action: 'pausa', tier: null,
      title: 'Pausa de disciplina',
      reason: `${disc.errorStreak} erros seguidos: o bot espera mais ${disc.left} mão${disc.left > 1 ? 's' : ''} antes de voltar. Agora ele veria ${NAME[lean]} (${ref.pct(pLean)}).`
    });
  }
  const lvl = reader.side === lean ? LEVEL.forte : LEVEL.moderado;
  return Object.assign(out, {
    signal: lean, action: 'apostar', tier: lvl,
    title: NAME[lean],
    reason: `${base.road.label}: ${why} → ${NAME[lean]} com ${ref.pct(pLean)} de chance.${readerNote}`
  });
}

module.exports = { decide, discipline, evOf, LEVEL, MIN_READ_HANDS, WATCH_EDGE, BET_EDGE, STRONG_EDGE, LOSS_STREAK, PAUSE_HANDS };
