'use strict';
// ================== STREAM — atualização ao vivo da mesa (SSE) ==================
// Cada mesa aberta no navegador mantém uma conexão text/event-stream. Quando
// uma mão chega (coleta ou botão), o servidor publica o estado novo e a tela
// redesenha sem precisar perguntar.

const conexoes = new Map();          // sessionId -> Set(res)
const MAX_POR_MESA = 12;             // abas abertas na mesma mesa
const PING_MS = 15000;

function abrir(req, res, sessionId) {
  let set = conexoes.get(sessionId);
  if (!set) { set = new Set(); conexoes.set(sessionId, set); }
  if (set.size >= MAX_POR_MESA) {
    res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Conexões demais nesta mesa' }));
    return;
  }
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',          // proxies não seguram os eventos
    'X-Content-Type-Options': 'nosniff'
  });
  res.write('retry: 1500\n\n');
  set.add(res);
  const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch (e) { /* fecha abaixo */ } }, PING_MS);
  const fechar = () => {
    clearInterval(ping);
    set.delete(res);
    if (!set.size) conexoes.delete(sessionId);
  };
  req.on('close', fechar);
  res.on('error', fechar);
}

function tem(sessionId) { const s = conexoes.get(sessionId); return !!(s && s.size); }

// dados pode ser uma função: só é calculada se houver alguém ouvindo.
function publicar(sessionId, tipo, dados) {
  const set = conexoes.get(sessionId);
  if (!set || !set.size) return 0;
  const payload = typeof dados === 'function' ? dados() : dados;
  const msg = `event: ${tipo}\ndata: ${JSON.stringify(payload == null ? {} : payload)}\n\n`;
  for (const res of set) { try { res.write(msg); } catch (e) { /* conexão caída sai no close */ } }
  return set.size;
}

function total() { let n = 0; for (const s of conexoes.values()) n += s.size; return n; }

module.exports = { abrir, publicar, tem, total };
