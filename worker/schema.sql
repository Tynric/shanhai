CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  unlocked INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  pay_code TEXT,
  last_pay_query_at INTEGER
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
  out_trade_no TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  amount INTEGER NOT NULL,
  payway TEXT NOT NULL,
  status TEXT NOT NULL,
  pay_payload TEXT,
  created_at INTEGER NOT NULL,
  paid_at INTEGER,
  last_query_at INTEGER,
  afdian_out_trade_no TEXT
);

CREATE TABLE IF NOT EXISTS codes (
  code_hash TEXT PRIMARY KEY,
  bound_user_id TEXT,
  bound_at INTEGER
);

CREATE TABLE IF NOT EXISTS webhook_events (
  out_trade_no TEXT PRIMARY KEY,
  processed_at INTEGER NOT NULL,
  result TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
CREATE INDEX IF NOT EXISTS idx_codes_bound ON codes(bound_user_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_afdian_trade ON orders(afdian_out_trade_no);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_pay_code ON users(pay_code);
