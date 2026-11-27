'use strict';
// Testes da ingestão pelo HTTP de verdade. Rodar: node tests/ingest.test.js
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bacc-ingest-test-'));
process.env.DATA_DIR = tmp;
process.env.INGEST_TOKEN = 'chave-de-teste-123';
process.env.INGEST_AUTO_USER = '';   // os primeiros testes exigem a mesa ligada à mão
process.env.PORT = '0';

const { server } = require('../server');
const { db } = require('../src/db');
const table = require('../src/table');

const results = [];
function assert(cond, msg) { results.push(!!cond); console.log((cond ? '  ok   ' : '  FALHOU ') + msg); }

let base;
async function call(method, p, body, key = 'chave-de-teste-123') {
  const r = await fetch(base + p, { method, headers: Object.assign({ 'content-type': 'application/json' }, key ? { 'x-ingest-key': key } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
  let j = null; try { j = await r.json(); } catch (e) { /* sem corpo */ }
  return { status: r.status, body: j };
}
const H = (round, result, extra) => Object.assign({ external_table_id: 'pp-sb1', round_id: round, result,
  cards_banker: ['AS', 'TH'], cards_player: ['9D', '5C', '2H'], total_banker: 1, total_player: 6, third_card_player: 1,
  observed_at: '2026-11-27T18:00:00.000Z', result_at: '2026-11-27T18:00:20.000Z', source: 'frame' }, extra || {});
const seq = sid => table.loadHands(db, sid).map(h => h.r).join('');

(async () => {
  await new Promise(r => server.listening ? r() : server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
  db.prepare('INSERT INTO sessions (id, label, created_by, created_at) VALUES (?, ?, ?, ?)').run('s1', 'Speed Baccarat 1', 'igor', new Date().toISOString());
  db.prepare("INSERT INTO ingest_tables (external_table_id, provider, session_id, created_at) VALUES ('pp-sb1', 'Pragmatic Play', 's1', 'x')").run();
  db.prepare("INSERT INTO ingest_tables (external_table_id, provider, session_id, enabled, created_at) VALUES ('pp-off', 'Pragmatic Play', 's1', 0, 'x')").run();

  console.log('Autenticação');
  assert((await call('POST', '/api/ingest/hand', H('r1', 'B'), null)).status === 401, 'sem X-Ingest-Key: 401');
  assert((await call('POST', '/api/ingest/hand', H('r1', 'B'), 'chave-errada-1234567')).status === 401, 'chave errada: 401');
  assert((await call('GET', '/api/ingest/state', undefined, null)).status === 401, 'GET também exige a chave');

  console.log('Mão e idempotência');
  let r = await call('POST', '/api/ingest/hand', H('r1', 'B'));
  assert(r.status === 200 && r.body.ok && r.body.created === true, 'rodada nova: 200 created:true');
  r = await call('POST', '/api/ingest/hand', H('r1', 'B'));
  assert(r.status === 200 && r.body.created === false, 'mesma rodada, mesmo resultado: created:false');
  r = await call('POST', '/api/ingest/hand', H('r1', 'P'));
  assert(r.status === 409 && r.body.conflict === true, 'mesma rodada, outro resultado: 409 conflict');
  assert(seq('s1') === 'B', 'só uma mão gravada');
  const row = db.prepare("SELECT * FROM hands WHERE round_id = 'r1'").get();
  assert(row.cards_banker === '["AS","TH"]' && row.total_player === 6 && row.third_card_player === 1 && row.status === 'completed' && row.source === 'frame', 'cartas, totais, terceira carta e origem gravados');
  r = await call('POST', '/api/ingest/hand', H('rC', 'P', { cards_banker: ['1S'], cards_player: ['10H', 'kd'] }));
  const rc = db.prepare("SELECT cards_banker, cards_player FROM hands WHERE round_id = 'rC'").get();
  assert(r.status === 200 && rc.cards_banker === null && rc.cards_player === '["TH","KD"]', 'carta inválida não derruba a mão; "10H" vira "TH"');
  assert(db.prepare("SELECT COUNT(*) c FROM ingest_events WHERE tipo = 'campos_invalidos'").get().c === 1, 'carta inválida fica registrada em ingest_events');
  await call('POST', '/api/ingest/hand/cancel', { external_table_id: 'pp-sb1', round_id: 'rC' });
  assert((await call('POST', '/api/ingest/hand', H(null, 'B'))).status === 400, 'mão sem round_id na rota normal: 400');
  assert((await call('POST', '/api/ingest/hand', H('rX', 'B', { external_table_id: 'nao-existe' }))).status === 404, 'mesa não mapeada: 404');
  assert((await call('POST', '/api/ingest/hand', H('rX', 'B', { external_table_id: 'pp-off' }))).status === 403, 'mesa desativada: 403');

  console.log('Formato do coletor');
  const coll = { provider: 'Pragmatic Play', table_id: 'pp-sb1', table_name: 'Speed Baccarat 1', round_id: 'r2',
    observed_at: '2026-11-27T18:01:00.000Z', result_at: '2026-11-27T18:01:20.000Z', status: 'completed', result: 'P',
    banker: { cards: ['KH', '7S'], total: 7 }, player: { cards: ['8C', 'QD'], total: 8 }, third_card: { banker: false, player: false },
    source: 'frame', source_reference: 'r2', correction_of: null };
  r = await call('POST', '/api/ingest/hand', coll);
  assert(r.status === 200 && r.body.created, 'corpo aninhado do coletor (table_id, banker.cards) é aceito');
  assert(db.prepare("SELECT cards_player, total_player FROM hands WHERE round_id = 'r2'").get().cards_player === '["8C","QD"]', 'cartas do formato aninhado gravadas');

  console.log('Lote (backfill)');
  r = await call('POST', '/api/ingest/batch', [H('r3', 'B'), H('r4', 'P'), H('r2', 'P'), H('r5', 'T')]);
  assert(r.status === 200 && r.body.created === 3 && r.body.skipped === 1, 'lote grava as novas e pula a repetida');
  assert(seq('s1') === 'BPBPT', 'ordem do lote preservada');
  const before = seq('s1');
  r = await call('POST', '/api/ingest/batch', [H('r6', 'B'), H('r3', 'P')]);
  assert(r.status === 409 && seq('s1') === before, 'conflito no lote: 409 e nada gravado (tudo ou nada)');
  r = await call('POST', '/api/ingest/batch', [H('r7', 'B'), H('r8', 'X')]);
  assert(r.status === 400 && seq('s1') === before, 'item inválido no lote: 400 e nada gravado');

  console.log('Correção e cancelamento');
  const ns = db.prepare('SELECT id, n FROM hands ORDER BY id').all();
  r = await call('POST', '/api/ingest/hand/correct', { external_table_id: 'pp-sb1', round_id: 'r4', result: 'B', cards_banker: ['9S', 'TD'], cards_player: ['2C', '3C'], totals: { banker: 9, player: 5 }, result_at: '2026-11-27T18:05:00.000Z' });
  assert(r.status === 200 && r.body.corrected, 'correção aceita');
  assert(seq('s1') === 'BPBBT', 'a correção ocupa o lugar da original na sequência do bot');
  const orig = db.prepare("SELECT * FROM hands WHERE round_id = 'r4'").get();
  const fix = db.prepare('SELECT * FROM hands WHERE correction_of = ?').get(orig.id);
  assert(orig.status === 'corrected' && fix.status === 'completed' && fix.result === 'B' && fix.total_banker === 9, 'original marcada corrected; nova linha com correction_of');
  assert(fix.round_id === 'r4', 'a correção mantém o round_id (índice parcial só olha completed)');
  assert(ns.every(x => db.prepare('SELECT n FROM hands WHERE id = ?').get(x.id).n === x.n), 'nenhum n já gravado mudou');
  r = await call('POST', '/api/ingest/hand', H('r4', 'B'));
  assert(r.status === 200 && r.body.created === false, 'reenvio da rodada corrigida com o resultado novo: created:false');
  r = await call('POST', '/api/ingest/hand', Object.assign({}, coll, { round_id: 'r3', result: 'P', status: 'corrected', correction_of: 'r3' }));
  assert(r.status === 200 && seq('s1') === 'BPPBT', 'status "corrected" vindo do coletor em /hand vira correção');
  r = await call('POST', '/api/ingest/hand/cancel', { external_table_id: 'pp-sb1', round_id: 'r5' });
  assert(r.status === 200 && r.body.cancelled && seq('s1') === 'BPPB', 'mão cancelada sai da sequência');
  r = await call('POST', '/api/ingest/hand/cancel', { external_table_id: 'pp-sb1', round_id: 'r5' });
  assert(r.status === 200 && r.body.cancelled === false, 'cancelar de novo é idempotente');
  assert((await call('POST', '/api/ingest/hand/cancel', { external_table_id: 'pp-sb1', round_id: 'nada' })).status === 404, 'cancelar rodada inexistente: 404');

  console.log('Sinal reavaliado');
  const log = db.prepare('SELECT real_result FROM signals_log WHERE session_id = ? ORDER BY hand_n').all('s1').map(x => x.real_result).join('');
  assert(log === 'PPB', 'avaliações do sinal acompanham correção e cancelamento');

  console.log('Sapato, saúde, estado e mapeamento');
  r = await call('POST', '/api/ingest/shoe', {});
  assert(r.status === 200 && table.loadSessionMeta(db, 's1').shoe_id === 2, 'shoe sem table_id usa a única mesa ativa e troca o sapato');
  await call('POST', '/api/ingest/hand', H('r9', 'P'));
  assert(db.prepare("SELECT shoe_id FROM hands WHERE round_id = 'r9'").get().shoe_id === 2, 'mão seguinte grava o sapato atual');
  r = await call('POST', '/api/ingest/shoe', {});
  assert(r.status === 200 && r.body.created === true && table.loadSessionMeta(db, 's1').shoe_id === 3, 'shoe com o sapato atual já usado abre outro');
  r = await call('POST', '/api/ingest/shoe', { table_id: 'pp-sb1' });
  assert(r.body.created === false && table.loadSessionMeta(db, 's1').shoe_id === 3, 'shoe repetido com o sapato vazio não abre outro');
  r = await call('POST', '/api/ingest/health', { table_id: 'pp-sb1', fase: 'aguardando', conexao: 'ok', lacunas: [{ de: 1, ate: 3 }], duplicatas: [], correcoes: [1, 2], campos_ausentes: ['cards'], maos: 12 });
  const hs = db.prepare('SELECT * FROM ingest_status').get();
  assert(r.status === 200 && hs.external_table_id === 'pp-sb1' && hs.lacunas === 1 && hs.correcoes === 2 && hs.maos === 12, 'saúde gravada em ingest_status (listas viram contagem)');
  r = await call('GET', '/api/ingest/state');
  assert(r.body.tables.length === 1 && r.body.tables[0].ultima_rodada.round_id === 'r9' && r.body.tables[0].status.fase === 'aguardando' && r.body.maos === 5, 'state: mesas ativas, última rodada, saúde e total de mãos');
  r = await call('GET', '/api/ingest/mapping');
  assert(r.body.mapping.length === 2 && r.body.mapping.some(m => m.external_table_id === 'pp-sb1' && m.session_id === 's1'), 'mapping devolve external_table_id → session_id');

  console.log('Backfill pelo bigRoad (sem round_id)');
  // Sapato 3 está vazio. O road traz 4 mãos; o site não tem nenhuma.
  const road = res => res.split('').map(x => ({ result: x, source: 'bigRoad' }));
  r = await call('POST', '/api/ingest/batch', { table_id: 'pp-sb1', hands: road('BPTB') });
  assert(r.status === 200 && r.body.created === 4, 'road novo entra inteiro');
  r = await call('POST', '/api/ingest/batch', { table_id: 'pp-sb1', hands: road('BPTB') });
  assert(r.status === 200 && r.body.created === 0, 'o mesmo road de novo não duplica nada');
  r = await call('POST', '/api/ingest/batch', { table_id: 'pp-sb1', hands: road('BPTBPP') });
  assert(r.body.created === 2, 'road maior: só as mãos novas entram');
  r = await call('POST', '/api/ingest/batch', { table_id: 'pp-sb1', hands: road('PPB') });
  assert(r.status === 409, 'road que não bate com o site: 409, nada gravado');
  r = await call('POST', '/api/ingest/batch', { table_id: 'pp-sb1', hands: [{ result: 'B' }, { result: 'P', round_id: 'x' }] });
  assert(r.status === 400, 'lote misturando mãos com e sem round_id: 400');

  console.log('Mesa');
  const st = table.fullState(db, 's1');
  const last = st.hands[st.hands.length - 1];
  const withCards = st.hands.filter(h => h.round_id === 'r9')[0];
  assert(withCards && Array.isArray(withCards.cards_banker) && last.r === 'P', 'fullState devolve as mãos com as cartas');
  assert(st.road.some(c => c.cells.some(x => x.cb)), 'o caminho da mesa leva as cartas de cada bolinha');
  assert(!JSON.stringify(st.pending).includes('AS'), 'o sinal do bot não carrega dado de carta');
  let undoErr = null; try { table.undo(db, 's1'); } catch (e) { undoErr = e; }
  assert(undoErr && undoErr.status === 409, 'Desfazer manual não apaga mão da coleta');

  console.log('Colocar tudo');
  db.prepare("INSERT INTO sessions (id, label, created_by, created_at) VALUES ('s-ct', 'Mesa CT', 'igor', 'x')").run();
  db.prepare("INSERT INTO ingest_tables (external_table_id, provider, session_id, created_at) VALUES ('pp-ct', 'Pragmatic Play', 's-ct', 'x')").run();
  const ct = (id, res) => Object.assign(H(id, res), { external_table_id: 'pp-ct' });
  // O coletor ligou com a mesa já andando: coletou só as 3 últimas mãos (com cartas).
  for (const [id, res] of [['c4', 'P'], ['c5', 'B'], ['c6', 'B']]) await call('POST', '/api/ingest/hand', ct(id, res));
  const sinaisAntes = db.prepare("SELECT COUNT(*) c FROM signals_log WHERE session_id = 's-ct'").get().c;
  // Admin clica em "Colocar tudo": o pedido vai na resposta da saúde.
  const adm = await (await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user: 'admin', pass: 'mota7' }) })).json();
  r = await (await fetch(base + '/api/admin/ingest', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + adm.token }, body: JSON.stringify({ external_table_id: 'pp-ct', comando: 'colocar_tudo' }) })).json();
  assert(r.pedido === true, 'admin pede "colocar tudo"');
  r = await call('POST', '/api/ingest/health', { table_id: 'pp-ct', conexao: 'ok' });
  assert(r.body.comandos.length === 1 && r.body.comandos[0] === 'colocar_tudo', 'o pedido chega ao coletor na resposta da saúde');
  r = await call('POST', '/api/ingest/health', { table_id: 'pp-ct', conexao: 'ok' });
  assert(r.body.comandos.length === 0, 'o pedido é entregue uma vez só');
  // O coletor manda o caminho da mesa naquele momento: B T P P B B (as 3 últimas são as que o site já tem).
  const roadCT = ['B', 'T', 'P', 'P', 'B', 'B'].map(x => ({ result: x }));
  r = await call('POST', '/api/ingest/batch', { table_id: 'pp-ct', modo: 'colocar_tudo', hands: roadCT });
  assert(r.status === 200 && r.body.created === 3 && r.body.kept === 3, 'entram só as 3 mãos do começo');
  assert(seq('s-ct') === 'BTPPBB', 'o começo entra ANTES das mãos coletadas ao vivo');
  const vivas = table.loadHands(db, 's-ct').filter(h => h.round_id);
  assert(vivas.length === 3 && vivas.every(h => h.cards_banker), 'as mãos ao vivo continuam com cartas e round_id');
  assert(db.prepare("SELECT COUNT(*) c FROM signals_log WHERE session_id = 's-ct'").get().c === sinaisAntes, 'nenhuma avaliação de sinal inventada para as mãos repostas');
  r = await call('POST', '/api/ingest/batch', { table_id: 'pp-ct', modo: 'colocar_tudo', hands: roadCT });
  assert(r.status === 200 && r.body.created === 0 && seq('s-ct') === 'BTPPBB', 'clicar de novo não duplica nada');
  r = await call('POST', '/api/ingest/hand', ct('c7', 'P'));
  assert(r.body.created && seq('s-ct') === 'BTPPBBP', 'a coleta ao vivo continua depois');
  r = await call('POST', '/api/ingest/hand', ct('c5', 'B'));
  assert(r.body.created === false, 'reenvio de rodada regravada continua idempotente');
  r = await call('POST', '/api/ingest/batch', { table_id: 'pp-ct', modo: 'colocar_tudo', hands: ['P', 'P', 'B'].map(x => ({ result: x })) });
  assert(r.status === 409 && seq('s-ct') === 'BTPPBBP', 'caminho que não termina com as mãos do site: 409, nada muda');

  console.log('Mesa nova ligada sozinha');
  require('../src/ingest').configure({ autoUser: 'igor' });
  db.prepare("INSERT INTO sessions (id, label, created_by, created_at) VALUES ('s-igor', 'Speed Baccarat 2', 'igor', 'x')").run();
  r = await call('POST', '/api/ingest/hand', Object.assign(H('n1', 'B'), { external_table_id: 'pp-sb2', table_name: 'Speed Baccarat 2' }));
  const auto = db.prepare("SELECT * FROM ingest_tables WHERE external_table_id = 'pp-sb2'").get();
  assert(r.status === 200 && r.body.created && auto && auto.session_id === 's-igor', 'mesa desconhecida liga sozinha na mesa de mesmo nome do usuário');
  r = await call('POST', '/api/ingest/hand', Object.assign(H('n2', 'P'), { external_table_id: 'pp-sb3', table_name: 'Speed Baccarat 3' }));
  const auto3 = db.prepare("SELECT s.created_by, s.label FROM ingest_tables t JOIN sessions s ON s.id = t.session_id WHERE t.external_table_id = 'pp-sb3'").get();
  assert(r.status === 200 && auto3 && auto3.created_by === 'igor' && auto3.label === 'Speed Baccarat 3', 'sem mesa de mesmo nome, cria uma para o usuário');
  assert((await call('POST', '/api/ingest/hand', H('n3', 'B', { external_table_id: 'pp-off' }))).status === 403, 'mesa desligada continua desligada');

  console.log('Stream');
  const login = await (await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user: 'igor', pass: 'sigma123' }) })).json();
  const tk = await (await fetch(base + '/api/sessions/s1/stream-ticket', { method: 'POST', headers: { authorization: 'Bearer ' + login.token } })).json();
  assert((await fetch(base + '/api/sessions/s1/stream?t=xxx')).status === 401, 'stream sem credencial: 401');
  const ac = new AbortController();
  const sr = await fetch(base + '/api/sessions/s1/stream?t=' + tk.ticket, { signal: ac.signal });
  assert(sr.status === 200 && /event-stream/.test(sr.headers.get('content-type')), 'stream abre com o bilhete do dono');
  const reader = sr.body.getReader();
  let got = '';
  const wait = (async () => { while (!/event: hand/.test(got)) { const { value, done } = await reader.read(); if (done) break; got += Buffer.from(value).toString(); } })();
  await call('POST', '/api/ingest/hand', H('r20', 'B'));
  await Promise.race([wait, new Promise(r => setTimeout(r, 3000))]);
  assert(/retry: 1500/.test(got) && /event: hand/.test(got) && /"pending"/.test(got), 'mão da coleta chega pelo stream com o estado novo');
  ac.abort();
  const other = await (await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user: 'tants', pass: 'tants1010' }) })).json();
  const tk2 = await (await fetch(base + '/api/sessions/s1/stream-ticket', { method: 'POST', headers: { authorization: 'Bearer ' + other.token } })).json();
  assert(!tk2.ticket, 'quem não é dono não recebe bilhete da mesa');

  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  const ok = results.filter(Boolean).length;
  console.log(`\n${ok}/${results.length} testes da ingestão passaram.`);
  process.exit(ok === results.length ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
