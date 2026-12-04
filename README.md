# 309 打印小店 · 订单状态看板（Cloudflare Workers 版）

打印店订单实时状态查询系统。顾客打开网页即可看到排队 / 待取件 / 配送三个阶段的所有订单，店主通过管理员密钥调用接口增删改。

本版本从「本地 Express + 内存数据」迁移到 **Cloudflare Workers + D1**，并接入了 **GitHub 自动部署**。

---

## 一、架构变化

| 项目 | 迁移前 | 迁移后 |
| --- | --- | --- |
| 运行环境 | 本机 Node.js + Express（端口 3090） | Cloudflare Workers（全球边缘节点） |
| 静态页面 | 本地 `sample.html`，双击打开 | `public/index.html`，由 Workers Assets 分发 |
| 数据存储 | 进程内存，重启即丢 | Cloudflare D1（SQLite），持久化 |
| 管理员密钥 | `server.js` 里明文硬编码 | Cloudflare Secret `ADMIN_KEY`，不进代码库 |
| 前端接口地址 | 写死 `http://localhost:3090/api` | 相对路径 `/api`，同源 |
| 断网行为 | 一次失败永久降级为 mock，必须刷新 | 单次失败只影响当轮，自动重试并恢复 |
| 部署方式 | 手动 `node server.js` | `git push` → 自动构建部署 |

### 目录结构

```
PrintQueue/
├── src/index.js          # Worker：全部 API 路由与业务逻辑
├── public/index.html     # 顾客看板页面（Workers Assets 直接分发）
├── schema.sql            # D1 建表语句
├── wrangler.jsonc        # Worker 配置：入口、静态资源、D1 绑定
├── package.json          # 仅含 wrangler 开发依赖与快捷脚本
├── .dev.vars             # 本地开发用密钥（已 gitignore，不提交）
├── .gitignore
├── boss_control/         # 店主控制台（易语言），不在 Worker 内运行
└── README.md
```

### 接口一览（与原版完全一致）

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/orders` | 否 | 订单列表 |
| POST | `/api/orders` | 是 | 新建订单，body `{id, type, is_urgent}` |
| PUT | `/api/orders/:id/status` | 是 | 改状态，body `{status}` |
| PUT | `/api/orders/:id/urgent` | 是 | 设/取消加急，body `{is_urgent}` |
| PUT | `/api/orders/:id/abnormal` | 是 | 设/取消异常，body `{is_abnormal}`，可加 `{description}` 自定义异常说明（缺省为"订单出现异常，请联系店主。"） |
| DELETE | `/api/orders/:id` | 是 | 销毁订单 |
| GET | `/api/settings` | 否 | 营业状态与公告 |
| PUT | `/api/settings` | 是 | 改营业状态与公告 |
| GET | `/api/health` | 否 | 健康检查 |

鉴权方式：请求头 `X-Admin-Key: <密钥>`。

---

## 一.5、给顾客分享"订单进度"链接

URL 带上 `?order=单号`（也兼容 `?id=单号`），页面顶部会放大显示该订单的实时状态，顾客打开就能关注自己这一个单：

```
https://queue.print309.store/?order=101
```

- 订单存在 → 顶部大字号显示「订单 101 + 状态（排队中/待配送/待取件/已送出）」，并标注自取/配送、加急、异常；同时**下方卡片池里对应那张卡片会加上深橙色粗边框**高亮，方便在队列里一眼找到。加急/异常不受影响。
- 订单暂不存在（例如刚下单还没从前端录入）→ 显示"查找中"，每 15 秒自动重试，一录入就自动出现。
- 不带参数打开 → 和原来一样，只显示三个池子，不出现焦点框，也没有高亮卡片。

> 注意：这个链接是**只读**的，顾客只能看状态，无法改订单。

---

## 二、开始之前

需要准备：

1. **Cloudflare 账号**（免费版即可，Workers 每日 10 万请求、D1 免费额度足够小店使用）
2. **GitHub 账号**
3. **Node.js 20 或更高**（本机已有 v26）
4. **Git**（本机当前没有安装，见第五节；也可以只用 GitHub 网页上传）

> 命令都在项目根目录 `D:\PrintQueue` 下执行。Windows 上把 `npx` 换成 `npm exec --` 也可以，但 `npx` 更短。

---

## 三、本地跑通（先在本机验证，再上云）

### 3.1 安装依赖

```powershell
npm install
```

> **npm 11 用户注意**：新版 npm 默认不执行依赖包的安装脚本，会提示
> `install-scripts workerd@... (postinstall: node install.js)`。
> 这会导致 `npm run dev` 报 `spawn EFTYPE`（本地运行时是未下载完整的占位文件）。
> 按提示批准后重装即可：
>
> ```powershell
> npm install-scripts approve workerd esbuild
> npm install
> ```
>
> 只影响本地 `dev`。线上 `wrangler deploy` 不需要 workerd（云端本来就用真实的运行时），所以部署不受影响。

### 3.2 登录 Cloudflare

```powershell
npx wrangler login
```

浏览器会弹出授权页，点 Allow。登录状态保存在本机，只需做一次。检查是否登录：

```powershell
npx wrangler whoami
```

### 3.3 创建 D1 数据库

```powershell
npx wrangler d1 create printqueue
```

命令会输出类似：

```
[[d1_databases]]
binding = "DB"
database_name = "printqueue"
database_id = "a1b2c3d4-...."
```

把 `database_id` 复制出来，替换 `wrangler.jsonc` 里的占位值：

```jsonc
"d1_databases": [
  {
    "binding": "DB",
    "database_name": "printqueue",
    "database_id": "a1b2c3d4-...."   // ← 换成你的真实 ID
  }
]
```

> `database_id` 不是密钥，可以安全地提交到 GitHub。
> 数据库名必须叫 `printqueue`，否则要同步修改 `package.json` 里的两个 `db:init:*` 脚本。

### 3.4 建表

本地库（供 `npm run dev` 使用）：

```powershell
npm run db:init:local
```

线上库（部署后才需要）：

```powershell
npm run db:init:remote
```

> **升级提示（重要）**：4.0 版本新增了 `orders.abnormal_description` 列。全新部署直接 `db:init:*` 即可（`schema.sql` 已含该列）；**已有数据库**需要先执行一次迁移再部署新代码：
>
> ```powershell
> npx wrangler d1 execute printqueue --remote --file ./migrations/001_add_abnormal_description.sql
> ```
> （本仓库已为你的线上库执行过这一步。）

`schema.sql` 用的是 `CREATE TABLE IF NOT EXISTS` 和 `INSERT OR IGNORE`，重复执行不会清空数据。

### 3.5 本地启动

`.dev.vars` 里已放好本地开发用的 `ADMIN_KEY`（已被 gitignore，不会上传）。启动：

```powershell
npm run dev
```

打开 <http://localhost:8787> 即可看到看板，接口同样是 `/api/...`。

### 3.6 本地冒烟测试

PowerShell 里试一遍（`$h` 里的密钥要和 `.dev.vars` 里的值一致）：

```powershell
$base = 'http://localhost:8787/api'
$h = @{ 'X-Admin-Key' = '<.dev.vars 里的 ADMIN_KEY>' }

Invoke-RestMethod "$base/orders"                                     # 期望空数组
Invoke-RestMethod "$base/orders" -Method Post -Headers $h -ContentType 'application/json' -Body '{"id":"101","type":"pickup","is_urgent":true}'
Invoke-RestMethod "$base/orders/101/status" -Method Put -Headers $h -ContentType 'application/json' -Body '{"status":"ready_pickup"}'
Invoke-RestMethod "$base/settings" -Method Put -Headers $h -ContentType 'application/json' -Body '{"notice":"今晚 22:00 后不接单"}'
Invoke-RestMethod "$base/orders"                                     # 期望看到 101，状态 ready_pickup
```

故意用错误密钥请求一次，应该返回 401：

```powershell
Invoke-RestMethod "$base/orders" -Method Post -Headers @{'X-Admin-Key'='wrong'} -ContentType 'application/json' -Body '{"id":"777"}'
```

---

## 四、部署到 Cloudflare

### 4.1 先用命令行部署一次（拿到 Worker 地址）

```powershell
npx wrangler deploy
```

成功后输出形如：

```
Deployed printqueue triggers
  https://printqueue.<你的子域>.workers.dev
```

`<你的子域>` 是账号的 workers.dev 子域，第一次部署时可能要求先在 Dashboard 里注册一个。

### 4.2 写入管理员密钥（Secret）

```powershell
npx wrangler secret put ADMIN_KEY
```

提示 `Enter a secret value:` 时粘贴密钥（输入不回显），回车。

**注意三点：**

1. 不要带换行、不要带首尾空格 —— 否则每次鉴权都会 401，而且极难排查。
2. **不要在 `wrangler.jsonc` 里写 `vars.ADMIN_KEY`**，那就是把明文写回代码库了。Secret 只存在于 Cloudflare 侧，`wrangler deploy` 不会覆盖它。
3. 密钥立刻生效，不需要重新部署。

查看与更新：

```powershell
npx wrangler secret list      # 只显示名字，不显示值
npx wrangler secret put ADMIN_KEY   # 再执行一次即覆盖
```

也可以在 **Dashboard → Workers & Pages → printqueue → Settings → Variables and Secrets** 里添加，类型选 **Secret**。

> 重置密钥就是重新 `put` 一次，然后把 `boss_control` 控制台里的旧密钥同步改掉。

### 4.3 对线上库建表

```powershell
npm run db:init:remote
```

确认表已存在：

```powershell
npx wrangler d1 execute printqueue --remote --command "SELECT name FROM sqlite_master WHERE type='table'"
```

### 4.4 线上验证

```powershell
$base = 'https://printqueue.<你的子域>.workers.dev/api'
$h = @{ 'X-Admin-Key' = '<你刚设置的密钥>' }

Invoke-RestMethod "$base/health"
Invoke-RestMethod "$base/orders"
Invoke-RestMethod "$base/orders" -Method Post -Headers $h -ContentType 'application/json' -Body '{"id":"201","type":"delivery"}'
```

浏览器打开你的 Worker 地址，卡片应在首屏加载后立即出现，之后每 15 秒刷新一次。

实时日志（排查线上问题很有用）：

```powershell
npm run logs
```

---

## 五、接入 GitHub 实现推送自动部署

### 5.1 把代码推上 GitHub

本机还没装 Git，先二选一：

- 安装 **Git for Windows**：<https://git-scm.com/download/win>，装完重开终端。
- 或安装 **GitHub Desktop**，用图形界面完成 init / commit / publish。

装好 Git 后：

```powershell
git init
git branch -M main

# 先确认敏感文件没有被加入：应只列出源码，没有 .dev.vars、node_modules、.wrangler
git add .
git status

git commit -m "feat: 迁移到 Cloudflare Workers + D1，密钥改用 Secret"
```

在 GitHub 网页上新建一个**空仓库**（不要勾选 README / .gitignore，避免首次推送冲突），然后：

```powershell
git remote add origin https://github.com/<你的用户名>/<仓库名>.git
git push -u origin main
```

> 没有 Git 的替代方案：GitHub 仓库页 → **Add file → Upload files**，把 `src/`、`public/`、`schema.sql`、`wrangler.jsonc`、`package.json`、`package-lock.json`、`.gitignore`、`README.md` 拖进去提交。**不要上传** `node_modules`、`.dev.vars`、`.wrangler`。
>
> 一定要有 `package-lock.json`，否则下面的 `npm ci` 会失败。

### 5.2 在 Cloudflare 里连接仓库

1. 打开 <https://dash.cloudflare.com> → 左侧 **Workers & Pages**
2. 如果已经用 `wrangler deploy` 部署过，就直接点进 `printqueue`；否则点 **Create → Workers → Connect to Git**
3. 授权 Cloudflare 访问 GitHub（可只授权单个仓库），选中刚才的仓库
4. 构建设置：

   | 字段 | 填写 |
   | --- | --- |
   | Production branch | `main` |
   | Build command | `npm ci` |
   | Deploy command | `npx wrangler deploy` |
   | Root directory | `/`（留空即可） |
   | Node version | 20 或 22（可用环境变量 `NODE_VERSION=20` 固定） |

5. 点 **Deploy**，等 1～2 分钟完成首次构建

构建时会自动：拉取仓库 → `npm ci` → `npx wrangler deploy`（配置和 D1 绑定都来自 `wrangler.jsonc`）。

> **关键点：** Worker 名字必须保持 `wrangler.jsonc` 里的 `"name": "printqueue"`。
> 如果 Dashboard 连接 Git 时自动新建了另一个名字的 Worker，之前 `wrangler secret put` 设置的密钥不属于它，表现为线上一直 500「服务端未配置 ADMIN_KEY」。解决：在 Dashboard 里给这个 Worker 再设一次 Secret，或者把 Worker 名字统一。

### 5.3 之后每次推送都自动上线

```powershell
git add .
git commit -m "调整公告文案"
git push
```

Cloudflare 监听到 `main` 分支的新提交后自动构建并切换版本，通常 1 分钟内生效。在 **Worker → Deployments** 页面能看到每次部署的提交 SHA、构建日志，并可一键回滚到历史版本。

补充规则：

- 非 `main` 分支的推送默认只会生成**预览版本**（preview URL），不影响生产，适合先验证改动。
- **D1 表结构不会自动迁移**。改了 `schema.sql` 后，记得手动执行一次 `npm run db:init:remote`。
- **Secret 不会因为自动部署而丢失**，它绑定在 Worker 上而非某次构建产物。
- 构建失败时页面仍跑旧版本，不会出现「部署一半挂掉」的情况。

---

## 六、常见问题

| 现象 | 原因与处理 |
| --- | --- |
| 部署报 `database_id ... not valid` / `database not found` | `wrangler.jsonc` 里还是占位 ID，按 3.3 换成真实 ID |
| 接口 500 且返回「服务端未配置 ADMIN_KEY」 | 没设 Secret，或设到了另一个名字的 Worker 上；执行 `wrangler secret put ADMIN_KEY` |
| 所有管理接口 401 | 密钥不匹配。检查是否多了换行/空格、本地是否改过 `.dev.vars`、控制台里是否还是旧密钥 |
| 报 `no such table: orders` | 表没建。本地执行 `npm run db:init:local`，线上执行 `npm run db:init:remote` |
| 页面白屏 / 404 | `public/index.html` 未提交，或 `wrangler.jsonc` 的 `assets.directory` 不对 |
| 页面能开但一直「连接异常」 | 打开浏览器控制台看 `/api/orders` 的响应；线上多半是上面两条（Secret / 建表） |
| 刚打开时短暂显示「连接异常」然后恢复 | 正常现象：首次请求还没回来或刚好碰上网络抖动，会自动重试 |
| `npm ci` 报 lockfile 不同步 | 本地执行 `npm install` 后把 `package-lock.json` 一起提交 |
| `npm run dev` 报 `spawn EFTYPE` 或 `Failed to validate workerd binary` | npm 11 拦了 workerd 的安装脚本，见 3.1 的说明，批准后重装 |
| `wrangler dev` 报端口被占用 | 换端口：`npx wrangler dev --port 8788` |
| 控制台程序连不上线上 | 见第七节，控制台里写的还是 `localhost:3090` |

---

## 七、店主控制台（`boss_control`）怎么办

`bosscontrol.exe` 是易语言写的桌面控制台，内部用 WinHTTP 访问 `http://localhost:3090`。它和网站后端是两套东西：

- **本地开发时**：先 `npm run dev`，控制台继续指向 `localhost:3090` 即可。但注意 Workers 本地端口是 **8787**，不是 3090，需要在控制台里改端口，或让 `wrangler dev --port 3090` 启动。
- **部署上线后**：控制台必须把地址改成 `https://printqueue.<你的子域>.workers.dev`，否则改的是你自己电脑上的本地库，网页上看不到变化。

`boss_control/控制台.e` 是易语言源码，需要用易语言打开、修改里边的接口地址后重新编译。这一步我没法替你完成（本机没有易语言环境，且我没有运行该 exe）。如果不能重新编译，可选方案是：在店里那台电脑上继续跑本地服务并把网页指向它，或另做一个网页版管理页。

---

## 八、安全清单

- [x] 生产密钥只存在于 Cloudflare Secret，仓库和构建日志里都没有
- [x] `.dev.vars` 已加入 `.gitignore`
- [ ] **换掉 2027 那个测试密钥**（它曾以明文出现在旧 `server.js` 和现在的控制台里，历史副本 `309printshop.zip` 也含明文）
- [ ] 订单号是公开可枚举的 3～4 位数字，任何拿到链接的人都能看到订单号（不含客户信息）。如果要放真实客户数据，请先做一层访问控制
- [ ] `CORS` 目前是 `*`，任何人都能读订单列表。这是看板本身的设计（顾客要公开看），写操作仍然要密钥
- [ ] 需要时可给 Worker 加 Cloudflare Rate Limiting 或 WAF 规则，防止密钥被暴力猜测

---

## 九、免费额度够不够用

Cloudflare 免费版 Workers 是 **每天 10 万次请求**，D1 免费额度是每天 500 万行读、10 万行写。

算一下这个看板：已改为**每 15 秒**轮询一次，每次并发请求 `/api/orders` 和 `/api/settings` 两个接口。

- 每个打开的标签页：86400 ÷ 15 × 2 ≈ **1.15 万次/天**
- 一个标签页：很宽裕（10 万/天额度只剩零头）
- 三个标签页同时常开约 3.5 万次/天，也在额度内

省额度（需要的话再改）：

1. 把两个接口合并成一个 `/api/board`，请求数直接减半；
2. 进一步拉长 `POLL_INTERVAL`（目前是 15000ms，可改到 20000～30000ms）；
3. 页面在后台时暂停轮询（现在已经会监听 `visibilitychange`，切回前台立刻刷新，但后台仍在轮询，可以改成后台时停掉定时器）。

订单量本身很小（内存 D1 一天几十次写），D1 额度完全不是瓶颈。

---

## 十、常用命令速查

| 命令 | 作用 |
| --- | --- |
| `npm run dev` | 本地启动（8787 端口，读 `.dev.vars`） |
| `npm run deploy` | 手动部署 |
| `npm run db:init:local` | 本地建表 |
| `npm run db:init:remote` | 线上建表 |
| `npm run logs` | 实时日志 |
| `npx wrangler secret put ADMIN_KEY` | 设置/更新密钥 |
| `npx wrangler secret list` | 查看已配置的密钥名 |
| `npx wrangler d1 execute printqueue --remote --command "SELECT * FROM orders"` | 查看线上订单 |
| `npx wrangler rollback` | 回滚到上一个部署版本 |
| `npx wrangler whoami` | 查看当前登录账号 |

---

## 十一、这次迁移已经验证过的部分

在本机实际跑过、不是"理论上应该行"：

- `wrangler deploy --dry-run` 打包成功，`wrangler.jsonc` 的入口、静态资源绑定、D1 绑定都能被正确解析。
- 用 Node 内置 SQLite 模拟 D1，直接执行 `src/index.js` 的 `fetch` 处理函数，跑完 30 条断言全部通过，覆盖：订单 CRUD、单号格式校验（2 位 / 5 位 / 数字型）、重复单号、状态非法值、404、鉴权（无密钥 / 错误密钥 / 未授权写设置）、设置项局部更新、列表排序、非法 JSON、未知路由、非 API 路径落到静态资源。也就是说 `<span>schema.sql</span>` 的 SQL 和全部接口行为都是对着真实 SQLite 跑通的。
- `package-lock.json` 已生成，`npm ci` 可用。
- 前端脚本单独抽出来用假 DOM + 可控的 fetch 跑过 16 条断言，覆盖：首轮失败显示异常、连续失败显示重试次数、失败期间持续请求、恢复后自动回到"连接正常"、**已经显示数据后再次抖动不会清空看板**、恢复后正确渲染三个池子与公告横幅。

**没有在本机验证的**（需要你的账号或真实运行时）：

- 真实 `wrangler dev`（本机 workerd 被 npm 的脚本策略拦住了，见 3.1）。
- 真正的云端部署、Secret 注入、GitHub 自动构建 —— 这些必须在你登录 Cloudflare 之后完成。
- 浏览器的实际渲染与样式（逻辑跑通了，但没有真实浏览器截图）。
