'use strict';
// ================== MENTE — 9 especialistas que se adaptam à mesa ==================
//
// O bot não segue uma regra fixa. Ele ouve vários "especialistas", cada um
// olhando a mesa de um jeito, e mede a cada mão quem está acertando AQUI:
//
//   ref      Referência: 100 milhões de mãos simuladas com as regras reais
//   mesa     Tendência da mesa: esta mesa está puxando mais B ou mais P?
//   shoe     Tendência do shoe atual (zera quando você marca Novo Shoe / Shuffle)
//   sit      Situações nesta mesa: o que veio depois de cada surf, xadrez, duplas…
//   k1..k4   Memória de sequências: o que veio depois dos últimos 1, 2, 3 e 4 resultados
//   classic  Leitura clássica: quanto ela está acertando nesta mesa
//
// Cada especialista dá uma chance de B. O bot junta tudo com peso proporcional
// ao desempenho de cada um NESTA mesa (média bayesiana de modelos, com memória
// que esquece aos poucos, para acompanhar mudanças de shoe e de ritmo).
//
// Todo especialista começa "puxado" para a referência e só se afasta dela
// quando a mesa mostra evidência. Numa mesa honesta, isso mantém o bot perto
// de 50,7% (o máximo real). Numa mesa que tem padrão de verdade, o especialista
// certo ganha peso e o bot passa a jogar o padrão sozinho.
//
// É causal: a chance da mão N+1 usa só as mãos 1..N.

const engine = require("./reference");
const P0 = engine.BANKER_BASELINE;

const EXPERTS = [
  { id: 'ref', label: 'Referência (100 mi de mãos)', prior: 0.80 },
  { id: 'mesa', label: 'Tendência desta mesa (B × P)', prior: 0.0333 },
  { id: 'shoe', label: 'Tendência do shoe atual', prior: 0.0333 },
  { id: 'sit', label: 'Situações nesta mesa (surf, xadrez, duplas…)', prior: 0.0334 },
  { id: 'k1', label: 'Memória: depois do último resultado', prior: 0.02 },
  { id: 'k2', label: 'Memória: depois dos 2 últimos', prior: 0.02 },
  { id: 'k3', label: 'Memória: depois dos 3 últimos', prior: 0.02 },
  { id: 'k4', label: 'Memória: depois dos 4 últimos', prior: 0.02 },
  { id: 'classic', label: 'Leitura clássica nesta mesa', prior: 0.02 }
];

// refPrior: peso inicial da referência. SHRINK: quantas mãos "de referência"
// cada especialista precisa superar antes de se afastar dela. FORGET: memória
// do desempenho (0,985 ≈ as últimas ~65 mãos pesam mais — o tamanho de uma mesa).
// Adaptação à mesa. Os valores anteriores (refPrior 0,80 · SHRINK.mesa 150 ·
// FORGET 0,997) exigiam 150 mãos para a mesa começar a pesar — e uma mesa tem
// 60 a 80 mãos, então ela nunca chegava lá: a referência ficava com ~80% do
// peso do começo ao fim e o bot repetia a base em vez de ler a mesa à frente.
//
// Medido em backtest (sapato honesto + mesas com viés de lado, grudentas e de
// xadrez): com estes valores o peso que a mesa conquista sobe de 21% para 41%,
// a cobertura de 47% para 82% e o acerto em sapato honesto de 45,9% para 48,5%,
// mantendo a média geral. FORGET mais baixo é o que faz o bot largar o ritmo
// antigo quando a mesa (ou o sapato) muda.
const CONFIG = { refPrior: 0.60, SHRINK: { mesa: 60, shoe: 60, sit: 40, k: 25, classic: 40 }, FORGET: 0.985 };
const ROAD_WINDOW = 60;

// Níveis de confiança do sinal (chance estimada do lado jogado).
const TIER_ALTA = 0.70;
const TIER_MEDIA = 0.55;
function tierOf(p) {
  if (p >= TIER_ALTA) return { key: 'alta', label: 'ALTA', title: 'MUITO CONFIANTE · 70%+ de chance' };
  if (p >= TIER_MEDIA) return { key: 'media', label: 'MÉDIA', title: 'CONFIANÇA MÉDIA' };
  return { key: 'baixa', label: 'BAIXA', title: 'CONFIANÇA BAIXA' };
}

function shrink(b, n, K, base) { return (b + K * base) / (n + K); }
function clampP(p) { return Math.min(0.97, Math.max(0.03, p)); }

// hands: [{r:'B'|'P'|'T', shoeId}]; opts.shoeId = shoe atual;
// opts.trace = true devolve a chance que o bot deu em cada mão (para testes).
function analyze(hands, opts = {}) {
  const E = EXPERTS.length;
  const others = 1 - EXPERTS[0].prior;
  const logPrior = EXPERTS.map((e, i) => Math.log(i === 0 ? CONFIG.refPrior : e.prior / others * (1 - CONFIG.refPrior)));
  const SHRINK = CONFIG.SHRINK, FORGET = CONFIG.FORGET;
  const L = new Float64Array(E);
  const hitsE = new Float64Array(E);
  const seenE = new Float64Array(E);
  const mains = [];
  let mesaB = 0, mesaN = 0, clHit = 0, clN = 0;
  const shoeCnt = new Map(), sitCnt = new Map();
  const kCnt = [null, new Map(), new Map(), new Map(), new Map()];
  const trace = opts.trace ? [] : null;

  function predict(shoeId) {
    const rd = engine.readRoad(mains.slice(-ROAD_WINDOW));
    const pr = engine.STATE_PRIOR[rd.state] || [P0];
    const ref = pr[0];
    const p = new Array(E);
    const ev = new Array(E).fill(0);
    p[0] = ref;
    p[1] = shrink(mesaB, mesaN, SHRINK.mesa, ref); ev[1] = mesaN;
    const sc = shoeCnt.get(shoeId) || [0, 0];
    p[2] = shrink(sc[0], sc[1], SHRINK.shoe, ref); ev[2] = sc[1];
    const st = sitCnt.get(rd.state) || [0, 0];
    p[3] = shrink(st[0], st[1], SHRINK.sit, ref); ev[3] = st[1];
    for (let k = 1; k <= 4; k++) {
      if (mains.length < k) { p[3 + k] = ref; continue; }
      const c = kCnt[k].get(mains.slice(-k).join('')) || [0, 0];
      p[3 + k] = shrink(c[0], c[1], SHRINK.k, ref); ev[3 + k] = c[1];
    }
    const cc = engine.classicCall(rd);
    if (cc.side === 'B' || cc.side === 'P') {
      const base = cc.side === 'B' ? ref : 1 - ref;
      const c = shrink(clHit, clN, SHRINK.classic, base);
      p[8] = cc.side === 'B' ? c : 1 - c;
    } else p[8] = ref;
    ev[8] = clN;
    for (let i = 0; i < E; i++) p[i] = clampP(p[i]);

    let mx = -Infinity;
    const lw = new Array(E);
    for (let i = 0; i < E; i++) { lw[i] = logPrior[i] + L[i]; if (lw[i] > mx) mx = lw[i]; }
    let sw = 0, sp = 0;
    const w = lw.map(x => Math.exp(x - mx));
    for (let i = 0; i < E; i++) { sw += w[i]; sp += w[i] * p[i]; }
    return { rd, ref, p, ev, w: w.map(x => x / sw), pB: sp / sw, classic: cc };
  }

  for (const h of hands) {
    if (h.r !== 'B' && h.r !== 'P') continue;
    const shoeId = h.shoeId || 1;
    const pr = predict(shoeId);
    const isB = h.r === 'B';
    if (trace) trace.push({ pB: pr.pB, r: h.r, classic: pr.classic.side, n: mains.length });
    for (let i = 0; i < E; i++) {
      L[i] = FORGET * L[i] + Math.log(isB ? pr.p[i] : 1 - pr.p[i]);
      seenE[i]++; if ((pr.p[i] >= 0.5) === isB) hitsE[i]++;
    }
    const b = isB ? 1 : 0;
    mesaB += b; mesaN++;
    const sc = shoeCnt.get(shoeId) || [0, 0]; sc[0] += b; sc[1]++; shoeCnt.set(shoeId, sc);
    const st = sitCnt.get(pr.rd.state) || [0, 0]; st[0] += b; st[1]++; sitCnt.set(pr.rd.state, st);
    for (let k = 1; k <= 4; k++) {
      if (mains.length < k) continue;
      const key = mains.slice(-k).join('');
      const c = kCnt[k].get(key) || [0, 0]; c[0] += b; c[1]++; kCnt[k].set(key, c);
    }
    if (pr.classic.side === 'B' || pr.classic.side === 'P') { clN++; if (pr.classic.side === h.r) clHit++; }
    mains.push(h.r);
  }

  const last = hands.length ? hands[hands.length - 1] : null;
  const shoeNow = opts.shoeId || (last && last.shoeId) || 1;
  const fin = predict(shoeNow);
  const experts = EXPERTS.map((e, i) => ({
    id: e.id, label: e.label, weight: fin.w[i], pB: fin.p[i], evidence: fin.ev[i],
    hitRate: seenE[i] ? hitsE[i] / seenE[i] : null, seen: seenE[i]
  }));
  // "Quanto o bot confia na própria mesa": peso que NÃO está na referência.
  const mesaTrust = 1 - fin.w[0];
  const top = experts.slice(1).sort((a, b) => b.weight - a.weight)[0];
  return { pB: fin.pB, experts, mesaTrust, top, mesa: { b: mesaB, n: mesaN }, rd: fin.rd, trace };
}

module.exports = { analyze, tierOf, EXPERTS, CONFIG, TIER_ALTA, TIER_MEDIA };
