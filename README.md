# PrintQueue · 打印店订单状态看板

> 面向小型打印店的实时订单状态看板：顾客扫码打开网页即可查看「排队中 / 打印中 / 待取件 / 配送」的订单进度，店主通过管理密钥或桌面控制台增删改订单。

A lightweight, real-time order status board for small print shops — built on **Cloudflare Workers + D1**, with a zero-build vanilla JS frontend.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-F38020?logo=cloudflare&logoColor=white)
![Cloudflare D1](https://img.shields.io/badge/Cloudflare-D1-F38020?logo=cloudflare&logoColor=white)
![No build step](https://img.shields.io/badge/frontend-vanilla%20JS-yellow)

---

## 简介

打印店常见的痛点是“我这个单做到哪一步了”。PrintQueue 把这个问题变成一个公开网页：顾客打开链接就能看到自己订单当前位于哪个环节，不用再打电话问。

整套系统由三部分组成：

- **顾客看板**：一个静态页面，按三个阶段分栏展示订单卡片，每 15 秒自动刷新。
- **管理接口**：一个用于增删改订单与店铺设置的 JSON API，写操作需要 `X-Admin-Key` 请求头。
- **可选桌面控制台**：仓库内的 `boss_control/` 是一个 Windows 端管理程序，仅作为 API 的调用方，不是运行网站的必要组件。

## 功能特性

### 顾客看板

- **三栏实时看板**：排队中订单 / 等待到店自取 / 配送订单，各自带数量统计与空状态文案。
- **15 秒轮询**：标签页切到后台时暂停，切回前台立即刷新。
- **订单追踪链接**：URL 带 `?order=101`（兼容 `?id=101`）时，顶部放大显示该订单的实时状态，并在卡片池中高亮对应卡片；订单尚不存在时显示“查找中”，录入后自动出现。
- **异常提示**：异常订单显示红色角标，悬停气泡优先展示异常说明；追踪模式下悬停其它卡片提示“不是您的订单”。
- **公告横幅**：支持多行文本；手机端超过 3 行自动折叠，展开状态跨刷新保留。
- **营业状态感知**：打烊时在“等待到店自取”栏内提示可自助取件。
- **深色模式**：按时间（18:00–08:00）、跟随系统、手动三种模式，长按浮动按钮切换，选择持久化。
- **移动端适配**：固定主题按钮与回到顶部按钮，卡片与气泡宽度按屏幕收敛。
- **空闲保护**：3 分钟无操作弹出“还在吗”确认框并暂停轮询，避免无人值守时持续消耗请求。

### 网络异常处理

- 单次失败只影响当轮，自动重试并恢复，不清空已展示的数据。
- 连续 4 次失败后，顶部横幅提示“无法连接至服务器”，各栏底部提示数据可能已过期。

### 交互细节

- 订单卡片进入 / 退出动画，基于 `data-id` 的增量对账渲染，更新时不重建 DOM。
- 加急订单在悬停时放大，卡片状态颜色随状态切换平滑过渡。
- 分栏背景在深色模式下使用独立的暗色渐变。

## 技术栈

| 层 | 选型 |
| --- | --- |
| 运行时 | Cloudflare Workers（ES Module） |
| 存储 | Cloudflare D1（SQLite） |
| 静态资源 | Workers Assets（`public/` 目录） |
| 前端 | 原生 HTML / CSS / JavaScript，无框架、无构建步骤 |
| 工具链 | Wrangler 4、Node.js ≥ 20 |

## 架构

```mermaid
flowchart LR
    U[顾客浏览器] -->|GET /| A[Workers Assets<br/>public/index.html]
    U -->|GET /api/orders<br/>GET /api/settings| W[Worker 路由]
    M[管理端 / 控制台] -->|X-Admin-Key| W
    W -->|D1 binding| D[(D1<br/>orders · settings)]
```

- `/api/*` 由 Worker 处理，其余路径交给 Workers Assets 返回静态文件。
- 所有响应带 `Cache-Control: no-store`，订单数据不会被浏览器或 CDN 缓存。
- 前端使用相对路径 `/api`，与页面同源，无需配置接口地址。

## 目录结构

```
.
├── src/index.js                  # Worker 入口：路由、鉴权、订单与设置逻辑
├── public/index.html             # 顾客看板（HTML + CSS + 原生 JS 单文件）
├── schema.sql                    # D1 建表与初始数据（幂等）
├── migrations/
│   └── 001_add_abnormal_description.sql
├── wrangler.jsonc                # Worker 名称、入口、静态资源、D1 绑定
├── package.json                  # 依赖与快捷脚本
├── .dev.vars.example             # 本地开发环境变量示例
└── boss_control/                 # 可选的 Windows 桌面控制台（非必需）
```

## 快速开始

```bash
# 1. 安装依赖
npm install

# 2. 登录 Cloudflare
npx wrangler login

# 3. 创建 D1 数据库，把输出的 database_id 填入 wrangler.jsonc
npx wrangler d1 create printqueue

# 4. 初始化表结构（本地 / 线上各一次）
npm run db:init:local
npm run db:init:remote

# 5. 本地开发：http://localhost:8787
npm run dev

# 6. 设置管理密钥并部署
npx wrangler secret put ADMIN_KEY
npm run deploy
```

`wrangler.jsonc` 中的 `database_id` 必须替换为上一步创建的真实 ID；`name` 字段决定 Worker 名称。若使用 Git 集成部署，Cloudflare 会在每次推送到生产分支时执行 `npx wrangler deploy`，其他分支可配置为生成独立的预览环境。

## 配置

| 名称 | 位置 | 说明 |
| --- | --- | --- |
| `DB` | `wrangler.jsonc` → `d1_databases` | D1 数据库绑定 |
| `ASSETS` | `wrangler.jsonc` → `assets` | 静态资源绑定，指向 `public/` |
| `ADMIN_KEY` | Cloudflare Secret / `.dev.vars` | 管理接口密钥；未配置时管理接口返回 500 |
| `POLL_INTERVAL` | `public/index.html` | 前端轮询间隔，默认 `15000` ms |
| `IDLE_MS` | `public/index.html` | 空闲确认弹窗触发时间，默认 3 分钟 |

本地开发时把 `.dev.vars.example` 复制为 `.dev.vars` 并填写 `ADMIN_KEY`；该文件已被 `.gitignore` 忽略，切勿提交。

## API

管理接口通过请求头鉴权：

```
X-Admin-Key: <ADMIN_KEY>
```

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/health` | 否 | 健康检查，返回当前时间 |
| GET | `/api/orders` | 否 | 订单列表，按创建时间排序 |
| POST | `/api/orders` | 是 | 新建订单 |
| PUT | `/api/orders/:id/status` | 是 | 更新状态 |
| PUT | `/api/orders/:id/urgent` | 是 | 设置 / 取消加急 |
| PUT | `/api/orders/:id/abnormal` | 是 | 设置 / 取消异常，可附带说明 |
| DELETE | `/api/orders/:id` | 是 | 删除订单 |
| GET | `/api/settings` | 否 | 营业状态与公告 |
| PUT | `/api/settings` | 是 | 更新营业状态与公告 |

### 请求示例

```bash
BASE=https://<your-worker-domain>/api
KEY=<ADMIN_KEY>

# 新建订单：订单号为 3~4 位数字，type 为 pickup 或 delivery
curl -X POST "$BASE/orders" \
  -H "X-Admin-Key: $KEY" -H "Content-Type: application/json" \
  -d '{"id":"101","type":"pickup","is_urgent":true}'

# 更新状态：waiting | printing | pending_delivery | ready_pickup | delivered
curl -X PUT "$BASE/orders/101/status" \
  -H "X-Admin-Key: $KEY" -H "Content-Type: application/json" \
  -d '{"status":"ready_pickup"}'

# 标记异常并附带说明（省略 description 时使用默认文案）
curl -X PUT "$BASE/orders/101/abnormal" \
  -H "X-Admin-Key: $KEY" -H "Content-Type: application/json" \
  -d '{"is_abnormal":true,"description":"文件缺少第 3 页，请到柜台确认"}'

# 更新公告
curl -X PUT "$BASE/settings" \
  -H "X-Admin-Key: $KEY" -H "Content-Type: application/json" \
  -d '{"is_open":false,"notice":"今晚 22:00 后不接单"}'
```

### 响应约定

订单对象：

```json
{
  "id": "101",
  "type": "pickup",
  "status": "ready_pickup",
  "is_urgent": true,
  "is_abnormal": false,
  "abnormal_description": "",
  "created_at": "2025-01-01T12:00:00.000Z"
}
```

错误响应统一为 `{"error": "..."}`：

| 状态码 | 场景 |
| --- | --- |
| 400 | JSON 非法、订单号格式错误、单号重复、状态值非法 |
| 401 | 缺少或错误的 `X-Admin-Key` |
| 404 | 订单不存在或路径不存在 |
| 500 | 未配置 `ADMIN_KEY`，或未捕获的内部错误 |

## 数据模型

```sql
CREATE TABLE orders (
  id                   TEXT PRIMARY KEY,          -- 3~4 位数字订单号
  type                 TEXT NOT NULL,             -- pickup | delivery
  status               TEXT NOT NULL,             -- waiting | printing | pending_delivery | ready_pickup | delivered
  is_urgent            INTEGER NOT NULL DEFAULT 0,
  is_abnormal          INTEGER NOT NULL DEFAULT 0,
  abnormal_description TEXT NOT NULL DEFAULT '',
  created_at           TEXT NOT NULL
);

CREATE TABLE settings (
  key   TEXT PRIMARY KEY,                         -- is_open | notice
  value TEXT NOT NULL
);
```

订单状态与看板分栏的对应关系：

| 状态 | 含义 | 分栏 |
| --- | --- | --- |
| `waiting` | 排队中 | 排队中订单 |
| `printing` | 打印中 | 排队中订单（排在排队订单之前） |
| `ready_pickup` | 待取件 | 等待到店自取 |
| `pending_delivery` | 待配送 | 配送订单 |
| `delivered` | 已送出 | 配送订单 |

`schema.sql` 使用 `CREATE TABLE IF NOT EXISTS` 与 `INSERT OR IGNORE`，可重复执行，不会清空既有数据。

## 前端行为说明

- **轮询**：`setTimeout` 链式调度，每轮并发请求 `/api/orders` 与 `/api/settings`；请求进行中不会叠加新请求，页面隐藏时停止。
- **渲染**：按 `data-id` 增量更新卡片，仅在新增 / 删除时播放进出动画，颜色与状态变化不触发重排。
- **订单追踪**：`?order=` 参数进入重点关注模式，顶部展示该订单，其余卡片悬停时提示“不是您的订单”。
- **主题**：`body.dark` 覆盖 CSS 变量；桌面端与移动端共用同一个浮动按钮，长按 500ms 打开模式菜单。

## 安全说明

- 读接口是**公开**的（顾客需要直接打开看板），订单号本身可枚举，但不包含客户信息；如需承载敏感数据，请在前面加一层身份校验（如 Cloudflare Access）。
- 写接口仅凭 `X-Admin-Key` 鉴权，密钥比较使用定长比较以避免时序差异。密钥只应存在于 Cloudflare Secret 或本地 `.dev.vars`，不要写进 `wrangler.jsonc` 或前端代码。
- `CORS` 允许任意来源读取，这是公开看板的设计取舍；写操作仍需要密钥。
- 生产环境建议配合 Cloudflare Rate Limiting 或 WAF 规则限制密钥猜测。

## 已知限制

- D1 表结构不会随代码部署自动迁移，修改 `schema.sql` 后需手动执行 `db:init:*` 或对应的迁移脚本。
- 没有登录体系与多店铺隔离，一个部署对应一家店。
- 桌面控制台为 Windows 专用，且需要单独配置接口地址与密钥。

## 贡献

欢迎提交 Issue 与 Pull Request。改动前建议先阅读 `src/index.js` 的路由与 `public/index.html` 的渲染逻辑，保持接口字段与状态枚举不变以免破坏兼容性。

## 许可证

本项目基于 [MIT License](LICENSE) 开源。
