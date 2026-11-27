'use strict';
// Backtest do bot único. Uso: node tests/backtest.js [sapatos por tipo]
// Mesas: honesta (8 baralhos, regras reais), viés de Player, grudenta (repete 60%), xadrez (alterna 60%).
const crypto = require('node:crypto');
const { decide } = require('../src/bot');
function rnd() { const b = new Uint32Array(1); crypto.randomFillSync(b); return b[0] / 4294967296; }
function newShoe() { const d = []; for (let k = 0; k < 32; k++) for (let v = 1; v <= 13; v++) d.push(v >= 10 ? 0 : v); for (let i = d.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [d[i], d[j]] = [d[j], d[i]]; } return d; }
function honest(n) {
  const out = []; let d = newShoe(), i = 0;
  const t = a => a.reduce((x, y) => x + y, 0) % 10;
  while (out.length < n) {
    if (d.length - i < 20) { d = newShoe(); i = 0; }
    const c = () => d[i++];
    const p = [c()], b = [c()]; p.push(c()); b.push(c());
    let pt = t(p), bt = t(b);
    if (pt < 8 && bt < 8) {
      let p3 = null;
      if (pt <= 5) { p3 = c(); p.push(p3); }
      if (p3 === null) { if (bt <= 5) b.push(c()); }
      else if (bt <= 2 || (bt === 3 && p3 !== 8) || (bt === 4 && p3 >= 2 && p3 <= 7) || (bt === 5 && p3 >= 4 && p3 <= 7) || (bt === 6 && (p3 === 6 || p3 === 7))) b.push(c());
      pt = t(p); bt = t(b);
    }
    out.push(pt > bt ? 'P' : bt > pt ? 'B' : 'T');
  }
  return out;
}
function markov(n, { pB = 0.5068, rep = null }) {
  const o = []; let last = null;
  while (o.length < n) {
    if (rnd() < 0.0952) { o.push('T'); continue; }
    const r = rep != null && last ? (rnd() < rep ? last : (last === 'B' ? 'P' : 'B')) : (rnd() < pB ? 'B' : 'P');
    o.push(r); last = r;
  }
  return o;
}
const KINDS = { honesta: () => honest(70), 'viés Player': () => markov(70, { pB: 0.44 }), grudenta: () => markov(70, { rep: 0.6 }), xadrez: () => markov(70, { rep: 0.4 }) };

function run(shoes) {
  const res = {};
  for (const k of Object.keys(KINDS)) {
    const o = { shoes, bets: 0, ok: 0, ev: 0, forte: 0, forteOk: 0, banker: 0, bankerOk: 0 };
    for (let s = 0; s < shoes; s++) {
      const hands = [], recent = [];
      for (const r of KINDS[k]()) {
        if (hands.length) {
          const d = decide(hands, { recent });
          const n = hands[hands.length - 1].n;
          let status = 'NEUTRO';
          if (d.signal !== 'N') status = r === 'T' ? 'PUSH' : r === d.signal ? 'ACERTO' : 'ERRO';
          recent.push({ hand_n: n, status });
          if (status === 'ACERTO' || status === 'ERRO') {
            o.bets++; const hit = status === 'ACERTO';
            if (hit) { o.ok++; o.ev += r === 'B' ? 0.95 : 1; } else o.ev -= 1;
            if (d.tier.label === 'FORTE') { o.forte++; if (hit) o.forteOk++; }
          }
          if (r !== 'T') { o.banker++; if (r === 'B') o.bankerOk++; }
        }
        hands.push({ n: hands.length + 1, r, shoeId: 1 });
      }
    }
    res[k] = o;
  }
  return res;
}
module.exports = { run, honest, markov };
if (require.main === module) {
  const shoes = Number(process.argv[2]) || 200;
  const res = run(shoes);
  const f = x => (x * 100).toFixed(1) + '%';
  for (const [k, o] of Object.entries(res)) {
    console.log(`${k.padEnd(12)} apostas/sapato ${(o.bets / shoes).toFixed(1).padStart(5)} · acerto ${f(o.ok / o.bets)} · retorno/aposta ${f(o.ev / o.bets).padStart(6)} · FORTE ${f(o.forteOk / (o.forte || 1))} (${o.forte}) · Sempre Banca ${f(o.bankerOk / o.banker)}`);
  }
}
