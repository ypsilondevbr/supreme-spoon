'use strict';
// Testes da plataforma (contas, perfil, anti-cheat, ranking, remoção do
// ranking). Rodar: node tests/platform.test.js
// Usa banco temporário próprio — não encosta no banco real nem no dos outros
// arquivos de teste.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bacc-plat-test-'));
process.env.DATA_DIR = tmp;

const { db } = require('../src/db');
const core = require('../src/table');
core.migrate(db);
const auth = require('../src/auth');
const platform = require('../src/platform');
platform.initSchema(db);

const results = [];
function assert(cond, msg) { results.push(!!cond); console.log((cond ? '  ok   ' : '  FALHOU ') + msg); }

function makeSession(id, label) {
  db.prepare('INSERT INTO sessions (id, label, created_by, created_at) VALUES (?, ?, ?, ?)')
    .run(id, label, 'test', new Date().toISOString());
  return id;
}
// Simula o que a rota faz: aplica a mão e depois registra na plataforma.
function play(sessionId, user, results_, opts) {
  const bulk = !!(opts && opts.bulk);
  for (const r of results_.split('')) {
    core.applyNewHand(db, sessionId, r);
    const n = core.loadHands(db, sessionId).length;
    platform.recordHand(db, { user, sessionId, handN: n, bulk, signal: 'B', realResult: r, status: r === 'B' ? 'ACERTO' : 'ERRO', label: 'Mesa' });
  }
}

console.log('Contas e papéis');
assert(auth.roleOf('admin') === 'admin', 'admin tem papel de administrador');
assert(auth.roleOf('igor') === 'user', 'conta comum tem papel de jogador');
assert(auth.verifyToken(auth.login('fernandosigma', 'fiz10kontem')).user === 'fernandosigma', 'login novo funciona');
assert(auth.login('admin', '123') === null, 'senha antiga do admin não funciona mais');
assert(auth.login('naoexiste', 'x') === null, 'usuário inexistente é recusado');
assert(auth.listUsers().length === 6, 'as 6 contas estão registradas');

console.log('Perfil');
const p0 = platform.getProfile(db, 'igor');
assert(p0.displayName === 'Igor' && p0.theme === 'light', 'perfil novo vem com nome e tema padrão');
const p1 = platform.saveProfile(db, 'igor', { displayName: 'Igor Sigma', theme: 'dark', accent: '#123456' });
assert(p1.displayName === 'Igor Sigma' && p1.theme === 'dark' && p1.accent === '#123456', 'perfil salva nome, tema e cor');
const p2 = platform.saveProfile(db, 'igor', { avatar: 'javascript:alert(1)' });
assert(p2.avatar === null, 'avatar que não é imagem em data URL é recusado');
// O formato que o navegador envia depois de reduzir a foto (JPEG em data URL).
const jpg = 'data:image/jpeg;base64,' + Buffer.alloc(3000, 7).toString('base64');
const p3 = platform.saveProfile(db, 'igor', { avatar: jpg });
assert(p3.avatar === jpg && p3.displayName === 'Igor Sigma', 'foto em JPEG é salva e não apaga o nome');
const p4 = platform.saveProfile(db, 'igor', { theme: 'light' });
assert(p4.avatar === jpg, 'trocar o tema não apaga a foto');
const p5 = platform.saveProfile(db, 'igor', { avatar: null });
assert(p5.avatar === null && p5.displayName === 'Igor Sigma', 'remover a foto mantém o nome');
// A política de conteúdo precisa liberar data: em img-src, ou a foto some.
assert(/img-src[^;]*data:/.test(require('fs').readFileSync(__dirname + '/../server.js', 'utf8')),
  'a política de conteúdo libera imagens em data URL');

console.log('Anti-cheat: marca ritmo impossível, sem banir');
const sFast = makeSession('s-fast', 'Mesa Rápida');
play(sFast, 'tants', 'B'.repeat(platform.PACE_WINDOW + 2));
const fastFlags = platform.listFlags(db, false).filter(f => f.sessionId === 's-fast');
assert(fastFlags.length === 1, `rajada de ${platform.PACE_WINDOW + 2} mãos uma a uma gera 1 aviso (achou ${fastFlags.length})`);
assert(fastFlags[0].reason === 'RITMO_IMPOSSIVEL', 'o aviso é de ritmo impossível');
assert(fastFlags[0].purged === false && fastFlags[0].reviewed === false, 'o aviso nasce aberto — nada é bloqueado nem removido sozinho');
assert(auth.login('tants', 'tants1010') !== null, 'o usuário marcado continua conseguindo entrar (não existe banimento)');

console.log('Anti-cheat: reposição em lote nunca marca ninguém');
const sBulk = makeSession('s-bulk', 'Mesa Reposição');
play(sBulk, 'isaac', 'B'.repeat(50), { bulk: true });
play(sBulk, 'isaac', 'P'.repeat(10)); // volta a clicar rápido depois de repor
const bulkFlags = platform.listFlags(db, false).filter(f => f.sessionId === 's-bulk');
assert(bulkFlags.length === 0, 'colar sequência e depois clicar rápido não gera aviso algum');

console.log('Tirar uma mesa do ranking');
const handsInSession = core.loadHands(db, 's-fast').length;
const out = platform.purgeSession(db, 's-fast', fastFlags[0].id);
assert(out.revertedHands === handsInSession, `as ${handsInSession} mãos da mesa deixam de contar como reais`);
assert(!platform.ranking(db).some(r => r.user === 'tants'), 'a mesa removida sai do ranking');
assert(core.loadHands(db, 's-fast').length === handsInSession, 'as mãos continuam na mesa do jogador');
assert(platform.listFlags(db, false).find(f => f.id === fastFlags[0].id).purged === true, 'o aviso fica marcado como resolvido');

console.log('Ranking e mesas ao vivo');
const rank = platform.ranking(db);
assert(rank.length >= 1, 'o ranking lista quem registrou mãos');
assert(rank[0].hands >= rank[rank.length - 1].hands, 'o ranking vem ordenado por volume');
assert(rank.every(r => r.position > 0 && r.displayName), 'cada linha traz posição e nome de exibição');
const live = platform.liveTables(db);
assert(live.length >= 2, 'as mesas ativas aparecem ao vivo');
assert(live[0].lastResult && live[0].hands > 0, 'cada mesa ao vivo traz último resultado e número de mãos');

console.log('Registro por usuário');
const blocks = platform.userBlocks(db, 'isaac', 200);
assert(blocks.length >= 1, 'o registro por usuário agrupa por mesa');
assert(blocks[0].rows.length > 0 && blocks[0].rows[0].mode === 'bot', 'cada bloco traz as jogadas com o modo usado');

console.log('Isolamento: apagar as tabelas plat_* não afeta a mesa');
const sKeep = makeSession('s-keep', 'Mesa Final');
play(sKeep, 'admin', 'BPBPBPB');
for (const t of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'plat_%'").all()) {
  db.exec(`DROP TABLE IF EXISTS ${t.name}`);
}
let stillWorks = true;
try { core.fullState(db, 's-keep'); core.applyNewHand(db, 's-keep', 'B'); }
catch (e) { stillWorks = false; console.error(e); }
assert(stillWorks, 'a mesa continua funcionando com as tabelas plat_* removidas');

fs.rmSync(tmp, { recursive: true, force: true });
const ok = results.filter(Boolean).length;
console.log(`\n${ok}/${results.length} testes da plataforma passaram.`);
process.exit(ok === results.length ? 0 : 1);
