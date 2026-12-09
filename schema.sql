-- 309 打印小店 · D1 数据库结构
-- 本地执行：npm run db:init:local
-- 线上执行：npm run db:init:remote

CREATE TABLE IF NOT EXISTS orders (
  id                   TEXT PRIMARY KEY,          -- 订单号，3~4 位数字
  type                 TEXT NOT NULL DEFAULT 'pickup',   -- pickup 自取 / delivery 配送
  status               TEXT NOT NULL DEFAULT 'waiting',  -- waiting / printing / pending_delivery / ready_pickup / delivered
  is_urgent            INTEGER NOT NULL DEFAULT 0,
  is_abnormal          INTEGER NOT NULL DEFAULT 0,
  abnormal_description TEXT NOT NULL DEFAULT '',  -- 异常描述，标记异常时可自定；默认见后端代码
  created_at           TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_orders_created_at ON orders(created_at);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,                -- is_open / notice
  value TEXT NOT NULL
);

-- 默认营业中、无公告；重复执行不会覆盖已有值
INSERT OR IGNORE INTO settings (key, value) VALUES ('is_open', 'true');
INSERT OR IGNORE INTO settings (key, value) VALUES ('notice', '');
