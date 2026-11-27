'use strict';
// ================== INGESTÃO — mãos vindas do coletor ==================
// O coletor roda fora do site e entrega as mãos por HTTP nas rotas
// /api/ingest/* (registradas em server.js). Este módulo traduz o corpo
// recebido e chama table.applyNewHand — a mesma porta de entrada dos botões,
// na mesma transação. Nada aqui encosta em src/bot/: o bot continua lendo
// só a sequência B/P/T.

const crypto = require('node:crypto');
const table = require('./table');
const { HttpError, nowIso } = table;

let CFG = { token: '', sendJson: null, onChange: () => {}, autoUser: '' };

// server.js chama uma vez: token (INGEST_TOKEN), sendJson e o aviso de
// mudança (para o stream da mesa).
function configure(opts) { CFG = Object.assign({}, CFG, opts); }

// As tabelas ficam em db.js. Aqui só se ajusta o formato de bancos que
// rodaram a primeira versão da ingestão (colunas diferentes).
function initSchema(db) {
  const cols = t => db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
  if (!cols('ingest_tables').includes('created_at')) db.exec("ALTER TABLE ingest_tables ADD COLUMN created_at TEXT NOT NULL DEFAULT ''");
  if (cols('ingest_status').includes('payload_json')) {
    db.exec(`DROP TABLE ingest_status; CREATE TABLE ingest_status (external_table_id TEXT PRIMARY KEY, conexao TEXT, fase TEXT,
      ultima_rodada TEXT, maos INTEGER DEFAULT 0, duplicatas INTEGER DEFAULT 0, lacunas INTEGER DEFAULT 0, correcoes INTEGER DEFAULT 0,
      campos_ausentes TEXT, atualizado_em TEXT)`);
  }
  if (cols('ingest_events').includes('kind')) {
    db.exec('DROP TABLE ingest_events; CREATE TABLE ingest_events (id INTEGER PRIMARY KEY AUTOINCREMENT, external_table_id TEXT, tipo TEXT, dados TEXT, em TEXT NOT NULL)');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_ingest_events_mesa ON ingest_events(external_table_id, id)');
}

// ------------------------------------------------------------ autenticação
// Máquina para máquina: X-Ingest-Key igual a INGEST_TOKEN. Token curto demais
// (ou ausente) desliga a ingestão inteira — melhor 503 que porta aberta.
const MIN_TOKEN = 16;
function ingestOnly(handler) {
  return async (req, res, params, query) => {
    if (!CFG.token || CFG.token.length < MIN_TOKEN) {
      return CFG.sendJson(res, 503, { ok: false, error: `Ingestão desligada: INGEST_TOKEN ausente ou com menos de ${MIN_TOKEN} caracteres` });
    }
    const got = Buffer.from(String(req.headers['x-ingest-key'] || ''));
    const want = Buffer.from(CFG.token);
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) {
      return CFG.sendJson(res, 401, { ok: false, error: 'X-Ingest-Key inválida' });
    }
    return handler(req, res, params, query);
  };
}

function evento(db, ext, tipo, dados) {
  db.prepare('INSERT INTO ingest_events (external_table_id, tipo, dados, em) VALUES (?, ?, ?, ?)')
    .run(ext || null, tipo, dados == null ? null : JSON.stringify(dados), nowIso());
}

// ------------------------------------------------------------ leitura do corpo
// Cartas: "AS", "TH", "9D". Aceita "10H" (vira "TH") e minúsculas. Carta fora
// do formato NÃO derruba a mão — o resultado é o dado essencial. As cartas
// daquele lado ficam vazias e o problema vai para ingest_events.
const CARD = /^(A|[2-9]|T|J|Q|K)[SHDC]$/;
function normCard(c) {
  if (typeof c !== 'string') return null;
  let x = c.trim().toUpperCase();
  if (/^10[SHDC]$/.test(x)) x = 'T' + x[2];
  return CARD.test(x) ? x : null;
}
function cards(v, problemas, lado) {
  if (v == null) return null;
  if (!Array.isArray(v)) { problemas.push(lado + ': não é lista'); return null; }
  if (!v.length) return null;
  const out = v.map(normCard);
  if (out.length > 3 || out.some(c => !c)) { problemas.push(lado + ': ' + JSON.stringify(v).slice(0, 80)); return null; }
  return out;
}
function total(v, problemas, lado) {
  if (v == null || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 9) { problemas.push(lado + ': total ' + String(v).slice(0, 10)); return null; }
  return n;
}
function stamp(v, problemas, campo) {
  if (v == null || v === '') return null;
  if (typeof v !== 'string' || v.length > 40 || isNaN(Date.parse(v))) { problemas.push(campo); return null; }
  return v;
}
function text(v, max) { return v == null || v === '' ? null : String(v).slice(0, max); }
function first(...vs) { for (const v of vs) if (v != null) return v; return null; }

// Aceita os nomes das colunas e o formato aninhado do coletor
// (table_id, banker:{cards,total}, player:{...}, third_card:{banker,player}, totals:{banker,player}).
function lerMao(b) {
  b = b || {};
  const bk = b.banker || {}, pl = b.player || {}, th = b.third_card || {}, tt = b.totals || {};
  const problemas = [];
  const meta = {
    round_id: text(b.round_id, 120),
    cards_banker: cards(first(b.cards_banker, bk.cards), problemas, 'cards_banker'),
    cards_player: cards(first(b.cards_player, pl.cards), problemas, 'cards_player'),
    total_banker: total(first(b.total_banker, bk.total, tt.banker), problemas, 'banker'),
    total_player: total(first(b.total_player, pl.total, tt.player), problemas, 'player'),
    third_card_banker: !!first(b.third_card_banker, th.banker),
    third_card_player: !!first(b.third_card_player, th.player),
    observed_at: stamp(b.observed_at, problemas, 'observed_at'),
    result_at: stamp(b.result_at, problemas, 'result_at'),
    source: text(b.source, 60),
    source_reference: text(b.source_reference, 200)
  };
  return { ext: text(first(b.external_table_id, b.table_id), 120), nome: text(b.table_name, 60), result: b.result, status: b.status, meta, problemas };
}

// ------------------------------------------------------------ mesa
// external_table_id → session_id. Sem id: só resolve se houver exatamente uma
// mesa ativa (o coletor manda /shoe com corpo vazio).
// Mesa nova vinda do coletor: com INGEST_AUTO_USER definido, o site liga
// sozinho. Usa a mesa desse usuário com o mesmo nome (se já existir e não
// estiver ligada a outra) ou cria uma. Sem INGEST_AUTO_USER → 404 como antes.
function ligarAutomatico(db, ext, nome) {
  const user = CFG.autoUser;
  if (!user || !/^[\w.:-]{1,120}$/.test(ext)) return null;
  const label = String(nome || 'Speed Baccarat 1').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 60) || 'Mesa';
  let s = db.prepare(`SELECT id FROM sessions WHERE created_by = ? AND label = ?
    AND id NOT IN (SELECT session_id FROM ingest_tables) ORDER BY created_at DESC LIMIT 1`).get(user, label);
  if (!s) {
    s = { id: crypto.randomUUID() };
    db.prepare('INSERT INTO sessions (id, label, created_by, created_at) VALUES (?, ?, ?, ?)').run(s.id, label, user, nowIso());
  }
  db.prepare('INSERT INTO ingest_tables (external_table_id, provider, session_id, enabled, created_at) VALUES (?, ?, ?, 1, ?)')
    .run(ext, 'Pragmatic Play', s.id, nowIso());
  evento(db, ext, 'mesa_ligada', { session_id: s.id, label, user });
  return db.prepare('SELECT * FROM ingest_tables WHERE external_table_id = ?').get(ext);
}

function sessaoDe(db, ext, nome) {
  if (ext) {
    const row = db.prepare('SELECT * FROM ingest_tables WHERE external_table_id = ?').get(ext) || ligarAutomatico(db, ext, nome);
    if (!row) throw new HttpError(404, `Mesa externa "${ext}" não está mapeada`);
    if (!row.enabled) throw new HttpError(403, `Mesa externa "${ext}" está desativada`);
    if (!db.prepare('SELECT 1 FROM sessions WHERE id = ?').get(row.session_id)) throw new HttpError(404, `Mesa externa "${ext}" aponta para uma mesa que não existe`);
    return { ext, sessionId: row.session_id };
  }
  const rows = db.prepare('SELECT * FROM ingest_tables WHERE enabled = 1').all();
  if (rows.length === 1) return { ext: rows[0].external_table_id, sessionId: rows[0].session_id };
  throw new HttpError(400, `Informe external_table_id (ou table_id): há ${rows.length} mesas ativas`);
}

const ok = (body, status = 200) => ({ status, body: Object.assign({ ok: status < 400 }, body) });

// ------------------------------------------------------------ operações
function aplicarMao(db, body) {
  const h = lerMao(body);
  const { ext, sessionId } = sessaoDe(db, h.ext, h.nome);
  if (!h.meta.round_id) throw new HttpError(400, 'round_id é obrigatório (mãos sem rodada só pelo /batch de backfill)');
  // O tracker manda status "corrected" pela rota normal quando vê a rodada
  // repetida com outro resultado. Sem este desvio viraria 409 — e o sink trata
  // 409 como entregue, então a correção sumiria.
  if (h.status === 'corrected') return corrigir(db, Object.assign({}, body, { external_table_id: ext }));
  if (h.status === 'cancelled') return cancelar(db, { external_table_id: ext, round_id: h.meta.round_id });
  if (h.problemas.length) evento(db, ext, 'campos_invalidos', { round_id: h.meta.round_id, problemas: h.problemas });
  try {
    const out = table.applyNewHand(db, sessionId, h.result, { meta: h.meta });
    if (!out.created) evento(db, ext, 'duplicata', { round_id: h.meta.round_id });
    else CFG.onChange(sessionId, 'hand');
    return ok({ created: out.created });
  } catch (e) {
    if (!e.conflict) throw e;
    evento(db, ext, 'conflito', { round_id: h.meta.round_id, result: table.norm(h.result) });
    return ok({ conflict: true }, 409);
  }
}

// Lote ordenado, tudo ou nada.
//  - itens COM round_id: gravados um a um, idempotentes (repetidas puladas).
//  - itens SEM round_id (bigRoad do sapato atual): alinhados contra o sapato
//    vigente do site. Se o site já tem as primeiras k mãos, só o resto entra.
//    Reenviar o mesmo road não duplica nada; road que não bate → 409.
const MAX_LOTE = 2000;
function aplicarLote(db, body) {
  const lista = Array.isArray(body) ? body : body && Array.isArray(body.hands) ? body.hands : null;
  if (!lista || !lista.length) throw new HttpError(400, 'Envie um array de mãos');
  if (lista.length > MAX_LOTE) throw new HttpError(400, `Máximo de ${MAX_LOTE} mãos por lote`);
  const extPadrao = body && !Array.isArray(body) ? text(first(body.external_table_id, body.table_id), 120) : null;
  if (body && body.modo === 'colocar_tudo') return colocarTudo(db, extPadrao, text(body.table_name, 60), lista);
  const itens = lista.map(lerMao);
  const semRodada = itens.filter(h => !h.meta.round_id).length;
  if (semRodada && semRodada !== itens.length) throw new HttpError(400, 'Não misture mãos com e sem round_id no mesmo lote');
  itens.forEach((h, i) => {
    if (!table.norm(h.result)) throw new HttpError(400, `item ${i}: resultado inválido`);
    if (h.status && h.status !== 'completed') throw new HttpError(400, `item ${i}: o lote aceita só mãos completed`);
  });
  const { ext, sessionId } = sessaoDe(db, itens[0].ext || extPadrao, itens[0].nome || (body && body.table_name));
  if (itens.some(h => h.ext && h.ext !== ext)) throw new HttpError(400, 'Um lote é de uma mesa só');

  let created = 0, skipped = 0, conflito = null;
  try {
    table.tx(db, () => {
      let fila = itens;
      if (semRodada) {
        const al = alinhar(db, sessionId, itens.map(h => table.norm(h.result)));
        if (al.conflito) { conflito = al; throw new HttpError(409, 'road desalinhado'); }
        skipped = al.desde;
        fila = itens.slice(al.desde);
      }
      fila.forEach((h, i) => {
        try {
          const out = table.applyNewHand(db, sessionId, h.result, { meta: h.meta, semSinal: !!semRodada });
          if (out.created) created++; else skipped++;
        } catch (e) { if (e.conflict) conflito = { index: i, round_id: h.meta.round_id }; throw e; }
      });
    });
  } catch (e) {
    if (!conflito) throw e;
    evento(db, ext, 'conflito_lote', conflito);
    return ok(Object.assign({ conflict: true }, conflito), 409);
  }
  evento(db, ext, semRodada ? 'backfill' : 'lote', { created, skipped });
  if (created) CFG.onChange(sessionId, 'hand');
  return ok({ created, skipped });
}

// ------------------------------------------------------------ colocar tudo
// Pedido do administrador (botão "Colocar tudo"): o coletor manda o caminho
// do sapato atual da mesa, como estava no momento do clique. O site já tem as
// mãos coletadas ao vivo desde que o coletor ligou — que são o FIM desse
// caminho. As que faltam são as do começo, e precisam entrar ANTES delas.
//
// Sem renumerar nada: as mãos ao vivo do sapato atual viram 'corrected'
// (saem da sequência, mas ficam gravadas) e são regravadas, com cartas e
// round_id, logo depois das mãos do começo. Nenhuma avaliação de sinal nova é
// criada (o bot não sinalizou essas mãos na hora).
const pendentes = new Map();     // external_table_id -> Set(comandos)

function pedirComando(ext, comando) {
  if (!pendentes.has(ext)) pendentes.set(ext, new Set());
  pendentes.get(ext).add(comando);
}

function colocarTudo(db, ext0, nome, lista) {
  const { ext, sessionId } = sessaoDe(db, ext0, nome);
  const road = lista.map(x => table.norm(x && typeof x === 'object' ? x.result : x));
  if (!road.length || road.some(r => !r)) throw new HttpError(400, 'Caminho da mesa vazio ou inválido');
  let out;
  table.tx(db, () => {
    const meta = table.loadSessionMeta(db, sessionId);
    const atuais = table.currentShoeHands(table.loadHands(db, sessionId), meta);
    const ladosSite = atuais.filter(h => h.r !== 'T').map(h => h.r);
    const ladosRoad = road.filter(r => r !== 'T');
    // As mãos do site precisam ser o fim do caminho da mesa.
    const k = ladosSite.length;
    const fim = ladosRoad.slice(ladosRoad.length - k);
    if (k > ladosRoad.length || fim.join('') !== ladosSite.join('')) {
      out = { status: 409, body: { ok: false, desalinhado: true, error: 'O caminho da mesa não termina com as mãos que o site já tem' } };
      return;
    }
    if (ladosRoad.length === k) { out = ok({ created: 0, skipped: atuais.length }); return; }
    // Até onde vai o começo: a posição no road da primeira mão (B/P) que o site já tem.
    let corte = road.length;
    if (k) { let vistos = 0; for (let i = 0; i < road.length; i++) if (road[i] !== 'T' && ++vistos === ladosRoad.length - k + 1) { corte = i; break; } }
    const comeco = road.slice(0, corte);
    // Empates que o site já tem antes da primeira mão (B/P) dele não se repetem.
    let empatesSite = 0;
    for (const h of atuais) { if (h.r !== 'T') break; empatesSite++; }
    while (empatesSite-- > 0 && comeco.length && comeco[comeco.length - 1] === 'T') comeco.pop();
    const marca = 'colocar_tudo ' + nowIso();
    for (const h of atuais) db.prepare("UPDATE hands SET status = 'corrected', source_reference = ? WHERE id = ?").run(marca, h.id);
    for (const r of comeco) table.applyNewHand(db, sessionId, r, { semSinal: true, meta: { source: 'colocar_tudo', observed_at: nowIso() } });
    for (const h of atuais) {
      const n = table.nextN(db, sessionId);
      table.insertHand(db, sessionId, n, h.r, meta.shoe_id, h.learned, {
        round_id: h.round_id, cards_banker: parseJson(h.cards_banker), cards_player: parseJson(h.cards_player),
        total_banker: h.total_banker, total_player: h.total_player, third_card_banker: h.third_card_banker,
        third_card_player: h.third_card_player, observed_at: h.observed_at, result_at: h.result_at,
        source: h.source, source_reference: 'regravada por colocar_tudo'
      });
    }
    out = ok({ created: comeco.length, kept: atuais.length });
  });
  evento(db, ext, out.status === 200 ? 'colocar_tudo' : 'colocar_tudo_falhou', out.body);
  if (out.status === 200 && out.body.created) CFG.onChange(sessionId, 'hand');
  return out;
}
function parseJson(v) { if (!v) return null; try { return JSON.parse(v); } catch (e) { return null; } }

// Compara o road recebido (B/P/T) com o sapato vigente do site, só pelos
// lados (B/P): o bigRoad nem sempre traz os empates como casas próprias.
function alinhar(db, sessionId, recebidos) {
  const meta = table.loadSessionMeta(db, sessionId);
  const site = table.currentShoeHands(table.loadHands(db, sessionId), meta).map(h => h.r);
  const siteLados = site.filter(r => r !== 'T');
  const empatesNoFim = site.length - 1 - site.map(r => r !== 'T').lastIndexOf(true);
  let k = 0, i = 0;
  for (; i < recebidos.length && k < siteLados.length; i++) {
    if (recebidos[i] === 'T') continue;
    if (recebidos[i] !== siteLados[k]) return { conflito: true, motivo: 'diverge', posicao: k };
    k++;
  }
  if (k < siteLados.length) return { desde: recebidos.length };      // o road é mais curto que o site: nada a acrescentar
  // Empates logo depois da última mão que o site já tem: pula os que o site já registrou.
  let t = 0;
  while (i < recebidos.length && recebidos[i] === 'T' && t < empatesNoFim) { i++; t++; }
  return { desde: i };
}

// Correção: acha a mão vigente da rodada, marca 'corrected' e grava a nova
// (mesmo round_id, correction_of = id da original) — tudo numa transação.
function corrigir(db, body) {
  const h = lerMao(body);
  const { ext, sessionId } = sessaoDe(db, h.ext, h.nome);
  // O tracker manda correction_of = round_id; o contrato manda round_id.
  const roundId = text(first(body && body.round_id, body && body.correction_of), 120);
  if (!roundId) throw new HttpError(400, 'round_id é obrigatório');
  const r = table.norm(h.result);
  if (!r) throw new HttpError(400, 'Resultado inválido: use B, P ou T');
  let out;
  table.tx(db, () => {
    const orig = table.completedOfRound(db, sessionId, roundId);
    if (!orig) {
      // Rodada que o site nunca recebeu: grava como mão nova.
      out = table.applyNewHand(db, sessionId, r, { meta: Object.assign({}, h.meta, { round_id: roundId }) });
      out.corrected = false;
      return;
    }
    if (orig.result === r) { out = { created: false, corrected: false }; return; }
    db.prepare("UPDATE hands SET status = 'corrected' WHERE id = ?").run(orig.id);
    out = table.applyNewHand(db, sessionId, r, { meta: Object.assign({}, h.meta, { round_id: roundId, correction_of: orig.id }) });
    out.corrected = true;
    out.from = orig.result;
  });
  if (out.corrected) evento(db, ext, 'correcao', { round_id: roundId, de: out.from, para: r });
  if (out.created) CFG.onChange(sessionId, 'hand');
  return ok({ created: !!out.created, corrected: !!out.corrected });
}

// Cancelamento: a mão vigente da rodada vira 'cancelled' e sai da sequência
// do bot; a avaliação feita contra ela some.
function cancelar(db, body) {
  const b = body || {};
  const { ext, sessionId } = sessaoDe(db, text(first(b.external_table_id, b.table_id), 120), text(b.table_name, 60));
  const roundId = text(b.round_id, 120);
  if (!roundId) throw new HttpError(400, 'round_id é obrigatório');
  let mudou = false;
  table.tx(db, () => {
    const cur = table.completedOfRound(db, sessionId, roundId);
    if (!cur) {
      if (db.prepare("SELECT 1 FROM hands WHERE session_id = ? AND round_id = ? AND status = 'cancelled'").get(sessionId, roundId)) return;
      throw new HttpError(404, 'Rodada não encontrada');
    }
    const prev = table.prevActivePos(db, sessionId, cur.id);
    db.prepare("UPDATE hands SET status = 'cancelled' WHERE id = ?").run(cur.id);
    table.reevaluate(db, sessionId, prev, null);
    mudou = true;
  });
  if (mudou) { evento(db, ext, 'cancelamento', { round_id: roundId }); CFG.onChange(sessionId, 'hand'); }
  return ok({ cancelled: mudou });
}

// Troca de sapato. Idempotente: se o sapato atual ainda está vazio, não abre
// outro (o coletor pode avisar duas vezes — mesa nova e contagem que zerou).
function trocarSapato(db, body) {
  const b = body || {};
  const { ext, sessionId } = sessaoDe(db, text(first(b.external_table_id, b.table_id), 120), text(b.table_name, 60));
  const meta = table.loadSessionMeta(db, sessionId);
  const vazio = !db.prepare("SELECT 1 FROM hands WHERE session_id = ? AND shoe_id = ? AND status = 'completed' LIMIT 1").get(sessionId, meta.shoe_id);
  if (vazio) return ok({ created: false });
  table.newShoe(db, sessionId);
  evento(db, ext, 'sapato', { shoe_id: meta.shoe_id + 1 });
  CFG.onChange(sessionId, 'shoe');
  return ok({ created: true });
}

// Estado do coletor (o snapshot de state.js). Listas viram contagem.
function registrarSaude(db, body) {
  const b = body || {};
  const ext = text(first(b.external_table_id, b.table_id), 120);
  if (!ext) throw new HttpError(400, 'Informe external_table_id (ou table_id)');
  const n = v => Array.isArray(v) ? v.length : Number.isFinite(Number(v)) ? Number(v) : 0;
  const ausentes = Array.isArray(b.campos_ausentes) ? b.campos_ausentes.slice(0, 20).map(x => String(x).slice(0, 40)) : [];
  const antes = db.prepare('SELECT conexao, lacunas FROM ingest_status WHERE external_table_id = ?').get(ext);
  db.prepare(`INSERT INTO ingest_status (external_table_id, conexao, fase, ultima_rodada, maos, duplicatas, lacunas, correcoes, campos_ausentes, atualizado_em)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(external_table_id) DO UPDATE SET conexao = excluded.conexao, fase = excluded.fase, ultima_rodada = excluded.ultima_rodada,
      maos = excluded.maos, duplicatas = excluded.duplicatas, lacunas = excluded.lacunas, correcoes = excluded.correcoes,
      campos_ausentes = excluded.campos_ausentes, atualizado_em = excluded.atualizado_em`).run(
    ext, text(b.conexao, 30), text(b.fase, 30), text(b.ultima_rodada, 120), n(b.maos), n(b.duplicatas), n(b.lacunas), n(b.correcoes),
    JSON.stringify(ausentes), nowIso());
  if (antes && antes.conexao !== text(b.conexao, 30)) evento(db, ext, 'conexao', { de: antes.conexao, para: text(b.conexao, 30) });
  if (antes && n(b.lacunas) > antes.lacunas) evento(db, ext, 'lacuna', { total: n(b.lacunas) });
  if (b.aviso) evento(db, ext, 'aviso_coletor', { aviso: text(b.aviso, 300) });
  const map = db.prepare('SELECT session_id FROM ingest_tables WHERE external_table_id = ?').get(ext);
  if (map) CFG.onChange(map.session_id, 'status');
  // Comandos pedidos no admin vão na resposta da saúde (o coletor pergunta a cada 5 s).
  const comandos = pendentes.has(ext) ? [...pendentes.get(ext)] : [];
  pendentes.delete(ext);
  return ok({ comandos });
}

// Situação da coleta de uma mesa do site (para a tela da mesa).
const ATRASO_MS = 90 * 1000;
function statusDaMesa(db, sessionId) {
  const t = db.prepare('SELECT * FROM ingest_tables WHERE session_id = ? AND enabled = 1').get(sessionId);
  if (!t) return null;
  const st = db.prepare('SELECT * FROM ingest_status WHERE external_table_id = ?').get(t.external_table_id);
  const ultima = db.prepare(`SELECT round_id, result, result_at, ts FROM hands WHERE session_id = ? AND round_id IS NOT NULL AND status = 'completed'
    ORDER BY n DESC LIMIT 1`).get(sessionId);
  const visto = st && st.atualizado_em ? Date.parse(st.atualizado_em) : 0;
  const atrasado = !visto || Date.now() - visto > ATRASO_MS;
  return {
    external_table_id: t.external_table_id, provider: t.provider,
    conexao: st ? st.conexao : null, fase: st ? st.fase : null, atualizado_em: st ? st.atualizado_em : null,
    atrasado, lacunas: st ? st.lacunas : 0, correcoes: st ? st.correcoes : 0,
    ultima: ultima || null
  };
}

function estadoColeta(db) {
  const tables = db.prepare('SELECT * FROM ingest_tables WHERE enabled = 1 ORDER BY external_table_id').all().map(t => {
    const meta = db.prepare('SELECT shoe_id FROM sessions WHERE id = ?').get(t.session_id);
    const maos = db.prepare("SELECT COUNT(*) c FROM hands WHERE session_id = ? AND status = 'completed'").get(t.session_id).c;
    const maosSapato = meta ? db.prepare("SELECT COUNT(*) c FROM hands WHERE session_id = ? AND shoe_id = ? AND status = 'completed'").get(t.session_id, meta.shoe_id).c : 0;
    const ultima = db.prepare(`SELECT round_id, result, result_at, ts FROM hands WHERE session_id = ? AND round_id IS NOT NULL AND status = 'completed'
      ORDER BY n DESC LIMIT 1`).get(t.session_id);
    const st = db.prepare('SELECT * FROM ingest_status WHERE external_table_id = ?').get(t.external_table_id);
    return Object.assign({}, t, { maos, maos_sapato: maosSapato, ultima_rodada: ultima || null, status: st || null });
  });
  // "maos" no topo: o runner do coletor lê s.maos quando há uma mesa só.
  const body = { tables };
  if (tables.length === 1) { body.maos = tables[0].maos; body.maos_sapato = tables[0].maos_sapato; }
  return ok(body);
}

function mapeamento(db) {
  return ok({ mapping: db.prepare('SELECT external_table_id, provider, session_id, enabled, created_at FROM ingest_tables ORDER BY external_table_id').all() });
}

// ------------------------------------------------------------ administração
function painelAdmin(db) {
  const mesas = db.prepare(`SELECT s.id, s.label, s.created_by, (SELECT COUNT(*) FROM hands h WHERE h.session_id = s.id) maos
    FROM sessions s ORDER BY s.created_at DESC LIMIT 300`).all();
  const eventos = db.prepare('SELECT * FROM ingest_events ORDER BY id DESC LIMIT 60').all();
  return {
    ligada: !!CFG.token && CFG.token.length >= MIN_TOKEN,
    pendentes: Object.fromEntries([...pendentes.entries()].map(([k, v]) => [k, [...v]])),
    mapeamento: estadoColeta(db).body.tables.concat(db.prepare('SELECT * FROM ingest_tables WHERE enabled = 0').all()),
    mesas, eventos
  };
}
function salvarMapeamento(db, body) {
  const b = body || {};
  const ext = text(b.external_table_id, 120);
  if (!ext || !/^[\w.:-]+$/.test(ext)) throw new HttpError(400, 'external_table_id inválido (letras, números, . : _ -)');
  if (b.comando === 'colocar_tudo') {
    const row = db.prepare('SELECT enabled FROM ingest_tables WHERE external_table_id = ?').get(ext);
    if (!row || !row.enabled) throw new HttpError(400, 'Mesa não ligada à coleta');
    pedirComando(ext, 'colocar_tudo');
    evento(db, ext, 'colocar_tudo_pedido', null);
    return { ok: true, pedido: true };
  }
  if (b.remove) { db.prepare('DELETE FROM ingest_tables WHERE external_table_id = ?').run(ext); return { ok: true }; }
  const sid = text(b.session_id, 80);
  if (!sid || !db.prepare('SELECT 1 FROM sessions WHERE id = ?').get(sid)) throw new HttpError(400, 'Mesa do site não encontrada');
  db.prepare(`INSERT INTO ingest_tables (external_table_id, provider, session_id, enabled, created_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(external_table_id) DO UPDATE SET provider = excluded.provider, session_id = excluded.session_id, enabled = excluded.enabled`)
    .run(ext, text(b.provider, 60) || 'Pragmatic Play', sid, b.enabled === false ? 0 : 1, nowIso());
  return { ok: true };
}

module.exports = {
  configure, initSchema, ingestOnly, sessaoDe, lerMao,
  aplicarMao, aplicarLote, corrigir, cancelar, trocarSapato, registrarSaude, estadoColeta, mapeamento,
  statusDaMesa, painelAdmin, salvarMapeamento, MIN_TOKEN
};
