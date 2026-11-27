'use strict';
// ================== LEITOR — viés e ritmo DESTA mesa (teste estatístico) ==================
// Veio do antigo Bot Exclusivo. Mede duas estruturas e só fala quando cada
// uma passa num teste de significância (z ≥ 2). Num sapato honesto quase
// sempre fica calado — que é a resposta certa. No bot unificado ele é a
// segunda opinião independente: quando concorda com a Mente, o sinal é FORTE.

const BASE_B = 0.5068;
const WINDOW = 60;       // mãos recentes para o viés de lado
const RHYTHM_WINDOW = 40; // transições recentes para o ritmo
const Z_MIN = 2.0;       // significância exigida para cada estrutura
const K_BIAS = 30;       // encolhimento do viés rumo à base
const K_RHYTHM = 24;     // encolhimento do ritmo rumo a 50%
const MIN_LIFT = 0.025;  // deslocamento mínimo da chance para opinar

function shrink(k, n, K, prior) { return (k + K * prior) / (n + K); }

function readTable(mainsAll) {
  const m = mainsAll.slice(-WINDOW);
  const n = m.length;
  const out = { n, ready: n >= 12, bias: null, rhythm: null, pB: BASE_B, lift: 0, side: null, reasons: [] };
  if (!out.ready) return out;

  // 1. viés de lado
  const b = m.filter(x => x === 'B').length;
  const zB = (b - n * BASE_B) / Math.sqrt(n * BASE_B * (1 - BASE_B));
  const bShare = shrink(b, n, K_BIAS, BASE_B);
  out.bias = { b, n, share: b / n, shrunk: bShare, z: zB, significant: Math.abs(zB) >= Z_MIN };

  // 2. ritmo (repete x alterna)
  const r = mainsAll.slice(-(RHYTHM_WINDOW + 1));
  let reps = 0, t = 0;
  for (let i = 1; i < r.length; i++) { t++; if (r[i] === r[i - 1]) reps++; }
  const zR = t ? (reps - t / 2) / Math.sqrt(t / 4) : 0;
  const repRate = shrink(reps, t, K_RHYTHM, 0.5);
  out.rhythm = { reps, t, rate: t ? reps / t : null, shrunk: repRate, z: zR, significant: Math.abs(zR) >= Z_MIN };

  // Combina só o que passou no teste.
  const last = mainsAll[mainsAll.length - 1];
  let pB = BASE_B;
  if (out.bias.significant) {
    pB += bShare - BASE_B;
    out.reasons.push(`a mesa está saindo ${bShare > BASE_B ? 'Banker' : 'Player'} além do normal (${b}/${n} Banker, z=${zB.toFixed(1)})`);
  }
  if (out.rhythm.significant && last) {
    const towardLast = repRate - 0.5;          // >0 repete, <0 alterna
    pB += last === 'B' ? towardLast : -towardLast;
    out.reasons.push(repRate > 0.5
      ? `a mesa costuma repetir o último resultado (${reps}/${t} repetições, z=${zR.toFixed(1)})`
      : `a mesa costuma alternar (${t - reps}/${t} trocas, z=${Math.abs(zR).toFixed(1)})`);
  }
  pB = Math.min(0.75, Math.max(0.25, pB));
  out.pB = pB;
  out.lift = pB - BASE_B;
  if (Math.abs(out.lift) >= MIN_LIFT) out.side = out.lift > 0 ? 'B' : 'P';
  return out;
}

module.exports = { readTable, Z_MIN, MIN_LIFT };
