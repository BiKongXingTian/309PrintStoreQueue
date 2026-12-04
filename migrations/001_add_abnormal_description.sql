-- 一次性迁移：给已存在的 orders 表增加 abnormal_description 列（已存在会报错，忽略即可）
ALTER TABLE orders ADD COLUMN abnormal_description TEXT NOT NULL DEFAULT '';