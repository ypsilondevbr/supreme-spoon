'use strict';
// ================== REFERÊNCIA — as regras do jogo em números ==================
// Speed Baccarat 1 (Pragmatic Play): 8 baralhos, regra oficial da terceira
// carta, Tie paga 8:1, Banker paga 0,95:1.
//
// STATE_PRIOR guarda, para cada situação da mesa (surf, xadrez, duplas…), a
// chance de Banker e de Tie na mão seguinte, medida em 100 milhões de mãos
// simuladas com essas regras e RNG criptográfico. É a "lei" do jogo: nenhuma
// mão registrada por usuários entra aqui.

const BANKER_BASELINE = 0.5068;   // Banker nas mãos sem empate
const THEORY = { B: 0.4586, P: 0.4462, T: 0.0952 };
const BANKER_PAYOUT = 0.95;
const POSTRESET_HANDS = 10;

function other(side) { return side === 'B' ? 'P' : 'B'; }
function mains(h) { return h.filter(x => x.r === 'B' || x.r === 'P'); }
function pct(x, d = 1) { return (x * 100).toFixed(d).replace('.', ',') + '%'; }
function streakInfo(m) {
  if (!m.length) return { r: null, len: 0 };
  const last = m[m.length - 1].r;
  let len = 0;
  for (let i = m.length - 1; i >= 0; i--) { if (m[i].r === last) len++; else break; }
  return { r: last, len };
}


const STATE_PRIOR = {
  inicio: [0.50729, 0.09496],
  seq_B_1: [0.50664, 0.09504],
  seq_B_2: [0.50721, 0.09512],
  seq_B_3: [0.50703, 0.09519],
  seq_P_1: [0.50684, 0.09517],
  seq_P_2: [0.50684, 0.09525],
  seq_P_3: [0.50689, 0.09509],
  surf_B_4: [0.50688, 0.09507],
  surf_B_5: [0.50638, 0.09546],
  surf_B_6: [0.50620, 0.09536],
  surf_B_7: [0.50714, 0.09495],
  surf_B_8: [0.50611, 0.09456],
  surf_B_9: [0.50759, 0.09477],
  surf_P_4: [0.50661, 0.09510],
  surf_P_5: [0.50629, 0.09498],
  surf_P_6: [0.50664, 0.09527],
  surf_P_7: [0.50575, 0.09505],
  surf_P_8: [0.50622, 0.09695],
  surf_P_9: [0.50584, 0.09482],
  xadrez_4: [0.50687, 0.09517],
  xadrez_5: [0.50718, 0.09520],
  xadrez_6: [0.50689, 0.09525],
  xadrez_7: [0.50613, 0.09512],
  xadrez_8: [0.50612, 0.09448],
  xadrez_9: [0.50623, 0.09455],
  xadrez_10: [0.50746, 0.09384],
  xadrezq_B: [0.50711, 0.09561],
  xadrezq_P: [0.50669, 0.09539],
  duplas_menor: [0.50659, 0.09523],
  duplas_igual: [0.50688, 0.09506],
  triplas_menor: [0.50645, 0.09523],
  triplas_igual: [0.50680, 0.09639],
  espelho_menor: [0.50715, 0.09545],
  umdois_2_1: [0.50671, 0.09520],
  umdois_1_1: [0.50651, 0.09476],
  umdois_2_2: [0.50703, 0.09560]
};

// Quantos casos sustentam cada situação acima. Situações raras têm referência
// menos firme, e o peso dela no cálculo escala com isso em vez de ser fixo.
const STATE_SAMPLE = {
  inicio: 1386654,
  seq_B_1: 14919955,
  seq_B_2: 9250109,
  seq_B_3: 6130081,
  seq_P_1: 14964887,
  seq_P_2: 9071752,
  seq_P_3: 5794956,
  surf_B_4: 3122396,
  surf_B_5: 1560504,
  surf_B_6: 778771,
  surf_B_7: 388126,
  surf_B_8: 193714,
  surf_B_9: 193000,
  surf_P_4: 2871068,
  surf_P_5: 1395733,
  surf_P_6: 679008,
  surf_P_7: 329841,
  surf_P_8: 160904,
  surf_P_9: 151765,
  xadrez_4: 5990580,
  xadrez_5: 2951910,
  xadrez_6: 1453832,
  xadrez_7: 716441,
  xadrez_8: 351860,
  xadrez_9: 172674,
  xadrez_10: 166358,
  xadrezq_B: 1516845,
  xadrezq_P: 1436306,
  duplas_menor: 2948730,
  duplas_igual: 1452532,
  triplas_menor: 1070551,
  triplas_igual: 174065,
  espelho_menor: 397853,
  umdois_2_1: 2950863,
  umdois_1_1: 1451948,
  umdois_2_2: 1453428
};

const REF_HANDS = 100000000;      // tamanho da referência que sustenta STATE_PRIOR
const TIE_PAYOUT_BREAKEVEN = 1 / 9; // Tie paga 8:1 → só vale acima de 11,1%

// ---------- Leitura da mesa: padrões de road usados pelos jogadores ----------
// Ordem de prioridade (o primeiro que casar é a leitura):
//  1. Xadrez quebrou  — xadrez de 4+ e a última coluna virou dupla (…B P B P P)
//  2. Surf / Dragão   — 4+ seguidas do mesmo lado
//  3. Xadrez          — alternância B P B P de 4+ (ping-pong / zig-zag)
//  4. Duplas          — colunas de 2 alternando (BB PP BB PP)
//  5. Triplas         — colunas de 3 alternando (BBB PPP BBB)
//  6. Espelho         — as 2 últimas colunas têm o mesmo tamanho (4+)
//  7. Um-dois         — colunas alternando tamanho 1 e 2 (B PP B PP)
//  8. Sequência curta / isolado
const SURF_BREAK_AT = 6;     // surf: a partir daqui a leitura clássica marca "ponto de quebra"
const XADREZ_BREAK_AT = 8;   // xadrez: idem

function runsOf(m) {
  const runs = [];
  for (const r of m) {
    const last = runs[runs.length - 1];
    if (last && last.r === r) last.len++; else runs.push({ r, len: 1 });
  }
  return runs;
}

function readRoad(m) {
  const n = m.length;
  if (!n) return { state: 'inicio', kind: 'inicio', side: null, len: 0, alt: 0 };
  const side = m[n - 1];
  const runs = runsOf(m);
  const cur = runs[runs.length - 1];
  const closed = runs.slice(0, -1);
  const len = cur.len;
  let alt = 1; for (let i = n - 1; i > 0; i--) { if (m[i] !== m[i - 1]) alt++; else break; }
  const base = { side, len, alt };

  // 1. xadrez quebrou: coluna atual = 2 e antes dela 3+ colunas de 1
  if (len === 2) {
    let singles = 0;
    for (let i = closed.length - 1; i >= 0 && closed[i].len === 1; i--) singles++;
    if (singles >= 3) return Object.assign(base, { state: 'xadrezq_' + side, kind: 'xadrezq', size: singles + 1 });
  }
  // 2. surf
  if (len >= 4) return Object.assign(base, { state: 'surf_' + side + '_' + Math.min(len, 9), kind: 'surf' });
  // 3. xadrez
  if (alt >= 4) return Object.assign(base, { state: 'xadrez_' + Math.min(alt, 10), kind: 'xadrez' });
  if (closed.length >= 2) {
    const a = closed[closed.length - 2].len, b = closed[closed.length - 1].len;
    // 4-6. colunas iguais: duplas, triplas, espelho
    if (a === b && a >= 2) {
      const L = a;
      const where = len < L ? 'menor' : len === L ? 'igual' : 'maior';
      if (where !== 'maior') {
        const kind = L === 2 ? 'duplas' : L === 3 ? 'triplas' : 'espelho';
        return Object.assign(base, { state: kind + '_' + where, kind, colLen: L, where });
      }
    }
    // 7. um-dois
    const z = closed.length >= 3 ? closed[closed.length - 3].len : 0;
    if (((a === 1 && b === 2) || (a === 2 && b === 1)) && z === b) {
      const expect = a; // o ritmo manda a próxima coluna ter o tamanho da penúltima
      if (len <= expect) return Object.assign(base, { state: 'umdois_' + expect + '_' + len, kind: 'umdois', expect });
    }
  }
  // 8. sequência curta
  return Object.assign(base, { state: 'seq_' + side + '_' + len, kind: 'seq' });
}

function roadLabel(rd) {
  switch (rd.kind) {
    case 'inicio': return 'Início do shoe';
    case 'surf': return `Surf de ${rd.side} ×${rd.len}`;
    case 'xadrez': return `Xadrez ×${rd.alt}`;
    case 'xadrezq': return `Xadrez ×${rd.size} quebrou em ${rd.side}${rd.side}`;
    case 'duplas': return `Duplas (xadrez duplo) — coluna ${rd.len}/2`;
    case 'triplas': return `Triplas — coluna ${rd.len}/3`;
    case 'espelho': return `Espelho de ${rd.colLen} — coluna ${rd.len}/${rd.colLen}`;
    case 'umdois': return `Um-dois — coluna ${rd.len}/${rd.expect}`;
    default: return rd.len === 1 ? `${rd.side} isolado` : `Sequência ${rd.side} ×${rd.len}`;
  }
}

// Nome da situação a partir da chave (para a tabela do bot).
function stateLabel(st) {
  if (st === 'inicio') return 'Início do shoe';
  const [k, a, b] = st.split('_');
  switch (k) {
    case 'surf': return `Surf de ${a} ×${b}${b === '9' ? '+' : ''}`;
    case 'xadrez': return `Xadrez ×${a}${a === '10' ? '+' : ''}`;
    case 'xadrezq': return `Xadrez quebrou em ${a}${a}`;
    case 'duplas': return a === 'menor' ? 'Duplas — completar o par' : 'Duplas — par completo';
    case 'triplas': return a === 'menor' ? 'Triplas — coluna incompleta' : 'Triplas — coluna completa';
    case 'espelho': return a === 'menor' ? 'Espelho — coluna incompleta' : 'Espelho — coluna completa';
    case 'umdois': return `Um-dois — coluna ${b}/${a}`;
    case 'seq': return b === '1' ? `${a} isolado` : `Sequência ${a} ×${b}`;
    default: return st;
  }
}
const STATE_ORDER = ['inicio', 'seq', 'surf', 'xadrez', 'xadrezq', 'duplas', 'triplas', 'espelho', 'umdois'];
function stateOrder(st) {
  const [k, a, b] = st.split('_');
  return STATE_ORDER.indexOf(k) * 1000 + (a === 'P' ? 100 : 0) + (Number(b) || Number(a) || (a === 'igual' ? 2 : 1));
}

// Leitura clássica: o que o jogador de road faria em cada padrão.
function classicCall(rd) {
  const L = roadLabel(rd), s = rd.side, o = s ? other(s) : null;
  switch (rd.kind) {
    case 'inicio': return { side: 'N', label: 'Aguardando mãos' };
    case 'surf': return rd.len >= SURF_BREAK_AT
      ? { side: o, label: `${L} → ponto de quebra do surf → ${o}` }
      : { side: s, label: `${L} → seguir o surf → ${s}` };
    case 'xadrez': return rd.alt >= XADREZ_BREAK_AT
      ? { side: s, label: `${L} → ponto de quebra do xadrez → ${s}` }
      : { side: o, label: `${L} → segue o xadrez → ${o}` };
    case 'xadrezq': return { side: s, label: `${L} → nova sequência, seguir → ${s}` };
    case 'duplas': case 'triplas': case 'espelho':
      return rd.where === 'menor'
        ? { side: s, label: `${L} → completar a coluna → ${s}` }
        : { side: o, label: `${L} → coluna completa, virar → ${o}` };
    case 'umdois': return rd.len < rd.expect
      ? { side: s, label: `${L} → completar → ${s}` }
      : { side: o, label: `${L} → virar → ${o}` };
    default: return { side: s, label: `${L} → seguir → ${s}` };
  }
}

// Bot: estima, para a situação atual, a chance de B, P e Tie juntando a
// referência de 100 mi de mãos com o que o site já registrou nessa situação.
// Escolhe o lado com maior chance — e a cada mão real a contagem é
// atualizada (é assim que ele "se corrige").

module.exports = {
  BANKER_BASELINE, THEORY, BANKER_PAYOUT, POSTRESET_HANDS, TIE_PAYOUT_BREAKEVEN, REF_HANDS,
  STATE_PRIOR, STATE_SAMPLE, SURF_BREAK_AT, XADREZ_BREAK_AT,
  mains, pct, streakInfo, runsOf, readRoad, roadLabel, stateLabel, stateOrder, classicCall
};
