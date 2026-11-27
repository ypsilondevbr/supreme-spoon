# Baccarat Sinal v4

Leitor de mesa para o **Speed Baccarat 1** (Pragmatic Play). Node 22 puro, sem dependências, SQLite nativo.

## Rodar

```bash
npm start            # http://localhost:8787
npm test             # bot + mesa + plataforma
npm run backtest     # mede o bot em 300 sapatos de cada tipo de mesa
npm run test:security   # com o servidor de pé: bash tests/security-test.sh 8787
```

## Estrutura

```
server.js            rotas HTTP, segurança, arquivos estáticos
src/
  db.js              SQLite (mesas, mãos, sinais, eventos)
  auth.js            contas e tokens
  table.js           mesa: registrar mão, desfazer, sapato, placar, relatório
  platform.js        perfil, ranking, vitrine ao vivo, anti-cheat
  ingest.js          mãos vindas do coletor (rotas /api/ingest/*)
  stream.js          atualização ao vivo da mesa (SSE)
  bot/
    index.js         o BOT ÚNICO: decide apostar / observar / ficar fora
    mind.js          Mente: 9 especialistas que se adaptam à mesa
    reader.js        Leitor: teste estatístico de viés e de ritmo
    reference.js     regras do jogo: tabela de 100 mi de mãos simuladas
public/              páginas (mesa, comunidade, como funciona, admin, login)
tests/               testes, backtest e suíte de segurança
docs/                PLANO-APRENDIZADO.md
```

## O bot

Junta os dois bots antigos num só e **não usa nenhum padrão registrado por usuários** — só as regras do jogo e as mãos do sapato atual da mesa.

| Deslocamento da Mente vs. referência | Leitor | Decisão |
|---|---|---|
| < 0,8 pp | — | Fora |
| 0,8 a 1,5 pp, ou sem confirmação | — | Observar (sem aposta) |
| ≥ 1,5 pp | concorda | Apostar · FORTE |
| ≥ 3 pp | qualquer | Apostar · MODERADO |

Depois de 3 erros seguidos, pausa de 3 mãos. Empate nunca é sinal.

Backtest (`npm run backtest`): num sapato honesto o bot aposta ~3 vezes por sapato e fica perto do zero a zero da margem da casa. Em mesas com viés ou ritmo ele aposta 5–10 vezes por sapato com retorno positivo. **Nenhum sistema vence uma mesa honesta**: o ganho do bot é apostar pouco quando não há nada a ler.

## Ingestão (coletor externo)

Rotas em `/api/ingest/*`, autenticadas pelo header `X-Ingest-Key` (= `INGEST_TOKEN`). Sem `INGEST_TOKEN`, respondem 503.
Cartas, totais, rodada e horários ficam gravados em `hands`; o bot continua lendo só B/P/T.
Mão corrigida ocupa o lugar da original (mesmo `round_id`, `correction_of` → original); mão cancelada sai da sequência; nenhum `n` é renumerado.
A coleta grava só as rodadas a partir de quando o coletor liga. **Colocar tudo** (admin → Coleta automática) pede ao coletor o caminho do sapato atual e o site completa o começo, antes das mãos ao vivo, sem duplicar e sem criar avaliações de sinal para mãos passadas (`/batch` com `modo: "colocar_tudo"`; o pedido chega ao coletor na resposta de `/health`).
A tela da mesa recebe as mãos por stream (`/api/sessions/:id/stream`, bilhete de 2 min) e cai para polling de 3 s se o stream falhar.
Mesa real nova é ligada sozinha na primeira mão (dono: `INGEST_AUTO_USER`, padrão `admin`); o vínculo também pode ser feito em **Administração → Coleta automática**.

## Deploy

Ver `DEPLOY.md`.
