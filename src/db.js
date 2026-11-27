'use strict';
// ================== BANCO DE DADOS (SQLite nativo do Node, sem dependências) ==================
// Mesas (sessions), mãos (hands), sinais avaliados (signals_log) e eventos de
// mesa (table_events). Cada mesa é isolada por session_id. As tabelas da
// plataforma (perfil, ranking, alertas) ficam em src/platform.js.

const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

// No Railway, anexe um Volume: ele define RAILWAY_VOLUME_MOUNT_PATH e o banco
// passa a morar lá (sobrevive a deploys). Sem volume, usa ./data (que no
// Railway é APAGADO a cada deploy).
const DATA_DIR = process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || path.join(__dirname, "..", "data");
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_PATH = path.join(DATA_DIR, 'baccarat.db');

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL DEFAULT 'Mesa',
  created_by TEXT,
  created_at TEXT NOT NULL,
  shoe_id INTEGER NOT NULL DEFAULT 1,
  last_dealer_change_n INTEGER NOT NULL DEFAULT 0,
  last_shuffle_n INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS hands (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  n INTEGER NOT NULL,
  result TEXT NOT NULL CHECK (result IN ('B','P','T')),
  shoe_id INTEGER NOT NULL,
  ts TEXT NOT NULL,
  learned INTEGER NOT NULL DEFAULT 1,  -- 0 = mão de demonstração (fora do ranking)
  -- Dados da coleta automática. Guardados junto da mão; o bot não lê nenhum.
  round_id TEXT,
  cards_banker TEXT,                   -- JSON: ["AS","TH"]
  cards_player TEXT,
  total_banker INTEGER,
  total_player INTEGER,
  third_card_banker INTEGER NOT NULL DEFAULT 0,
  third_card_player INTEGER NOT NULL DEFAULT 0,
  observed_at TEXT,
  result_at TEXT,
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed','corrected','cancelled')),
  correction_of INTEGER,               -- hands.id da mão que esta corrige
  source TEXT,
  source_reference TEXT
);
CREATE INDEX IF NOT EXISTS idx_hands_session ON hands(session_id, n);

CREATE TABLE IF NOT EXISTS signals_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  hand_n INTEGER NOT NULL,
  signal TEXT NOT NULL,
  conf TEXT,
  conf_label TEXT,
  reason TEXT,
  contrib_json TEXT,
  real_result TEXT,
  status TEXT,
  ts TEXT NOT NULL,
  alt_signal TEXT,   -- leitura clássica (surf/quebra/ping-pong)
  alt_status TEXT,
  alt_reason TEXT,
  tie_pct REAL
);
CREATE INDEX IF NOT EXISTS idx_signals_session ON signals_log(session_id, id);
CREATE INDEX IF NOT EXISTS idx_signals_hand ON signals_log(session_id, hand_n);

CREATE TABLE IF NOT EXISTS table_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  hand_n INTEGER NOT NULL,
  type TEXT NOT NULL,
  label TEXT NOT NULL,
  ts TEXT NOT NULL
);

`);

// Colunas da coleta em bancos antigos (PRAGMA + ALTER). Precisa rodar ANTES
// do índice abaixo: num banco antigo, round_id e status ainda não existem.
// table.migrate() chama a mesma função.
const HAND_META_COLS = [
  ['round_id', 'TEXT'], ['cards_banker', 'TEXT'], ['cards_player', 'TEXT'],
  ['total_banker', 'INTEGER'], ['total_player', 'INTEGER'],
  ['third_card_banker', 'INTEGER NOT NULL DEFAULT 0'], ['third_card_player', 'INTEGER NOT NULL DEFAULT 0'],
  ['observed_at', 'TEXT'], ['result_at', 'TEXT'],
  ['status', "TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed','corrected','cancelled'))"],
  ['correction_of', 'INTEGER'], ['source', 'TEXT'], ['source_reference', 'TEXT']
];
function ensureHandColumns(d) {
  const cols = d.prepare('PRAGMA table_info(hands)').all().map(c => c.name);
  if (!cols.includes('learned')) d.exec('ALTER TABLE hands ADD COLUMN learned INTEGER NOT NULL DEFAULT 1');
  for (const [c, t] of HAND_META_COLS) if (!cols.includes(c)) d.exec(`ALTER TABLE hands ADD COLUMN ${c} ${t}`);
  // Um índice antigo (sem o filtro de status) impediria a correção de manter o round_id.
  const old = d.prepare("SELECT sql FROM sqlite_master WHERE name = 'ux_hands_round'").get();
  if (old && !/status/.test(old.sql)) d.exec('DROP INDEX ux_hands_round');
  // Parcial: só a mão vigente (completed) de cada rodada é única. A original
  // de uma correção vira 'corrected' e sai do índice — a nova mantém o round_id.
  d.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ux_hands_round ON hands(session_id, round_id)
    WHERE round_id IS NOT NULL AND status = 'completed'`);
}
ensureHandColumns(db);

// Coleta automática: mesa real → mesa do site, saúde do coletor e eventos.
db.exec(`
CREATE TABLE IF NOT EXISTS ingest_tables (
  external_table_id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  session_id TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ingest_status (
  external_table_id TEXT PRIMARY KEY,
  conexao TEXT,
  fase TEXT,
  ultima_rodada TEXT,
  maos INTEGER DEFAULT 0,
  duplicatas INTEGER DEFAULT 0,
  lacunas INTEGER DEFAULT 0,
  correcoes INTEGER DEFAULT 0,
  campos_ausentes TEXT,
  atualizado_em TEXT
);
CREATE TABLE IF NOT EXISTS ingest_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  external_table_id TEXT,
  tipo TEXT,
  dados TEXT,
  em TEXT NOT NULL
);
`);

module.exports = { db, DB_PATH, DATA_DIR, ensureHandColumns, HAND_META_COLS };
