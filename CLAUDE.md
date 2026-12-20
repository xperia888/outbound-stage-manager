# CLAUDE.md — Orderflow（outbound-stage-manager）

出库现场工具：Outbound Staging（暂存区看板）、Order Intake / Outbound Control、Pick Planner、Picker Group Board、Staging TV、Picker List。
通用代码规则见 `AI_RULES.md`（照做；其中 TypeScript / ESLint 的写法不适用，这个仓库是纯 HTML + JS）。

## 两条线，不要混
| 分支 | 是什么 | 数据在哪 |
|---|---|---|
| `main` | **正在现场使用的版本**（GitHub Pages / Cloudflare），ONT 和 CHINO 两个仓库各一块看板 | Google Sheets，经 Apps Script（`Code.gs`） |
| `wms-integration` | 接 WMS 的版本，只在测试 WMS 上预览 | WMS 的 Orderflow API（`/api/orderflow/...`） |

- **改 `wms-integration` 时不能动现场版**：不改 `Code.gs`、Sheets、`main` 上的页面行为。现场页面要改，单独从 `main` 开分支。
- `preview/build.py` 生成预览页时会检查：输出里留有 Apps Script 地址、或插件有 bridge 没处理的后端函数，就停止构建（`python3 preview/build.py --check` 只做后一项检查）。
- **插件新增后端函数（Code.gs 的 `case`）时，同时在 `preview/wms-bridge.js` 加处理**：接到 WMS API（并在后端加接口），或明确回 `notHere(...)`。
- `main` 每次推送后，GitHub Actions（`.github/workflows/sync-wms-integration.yml`）自动把 main 合并进 `wms-integration`，跑测试和预览构建；失败会开一个 issue「wms-integration sync failed」。

## 铁律
- 不碰生产 WMS，不碰现场正在用的 Sheets。测试只用测试 WMS 和测试看板。
- 不提交密钥、access code、Orderflow key（access code 在 Apps Script 的 Script Properties 里）。
- `main` 上的文件会被 GitHub Pages 公开，别放内部地址或账号信息。

## 业务规则在 WMS 后端仓库
`onuswms-backend/docs/WMS-RULES.md`（第 5 节是 Orderflow：发单时段、小包按拣货单一行、拣货员由组长指定、PDA 共享账号绑定、暂存位移动带动库存）和 `docs/WMS-DECISIONS.md`。
WMS 侧的 Orderflow 代码：`onuswms-backend/app/Services/Orderflow/`（`Orders`、`PickPlan`、`PickQueue`、`Staging`、`Roster`、`ReleaseWindow`）。
规则改了，回后端仓库更新这两份文档。

## 文件
| 文件 | 用途 |
|---|---|
| `index.html` | 暂存区看板（现场版主页面） |
| `intake.html` / `pick-planner.html` / `pick-board.html` / `dashboard.html` | Order Intake、Pick Planner、Picker Group Board、TV 看板 |
| `pick-rules.js`、`pick-cloud.js`、`pick-dash.js`、`pick-theme.css` | 拣货页面共用：优先级规则、后端连接、看板数字、主题 |
| `Code.gs` | 现场版的 Apps Script 后端（Sheets） |
| `help.js` + `help/` | 每页顶部的使用说明和截图 |
| `preview/` | WMS 预览：`build.py`（`WIRED` = 已接 WMS 的页面）、`wms-bridge.js`（把页面的 `cloud(fn, args)` 转成 WMS API）、`roster.html`、`follow-wh.js` |

## WMS 预览怎么接
- 页面原本调 `cloud(fn, args)` 去 Apps Script；预览版由 `preview/wms-bridge.js` 接住，转到同一台服务器的 `/api/orderflow/...`。
- 登录：优先用浏览器里已登录的 WMS token（localStorage `ACCESS-TOKEN`）；否则输入 Orderflow key（测试 WMS 上 `php artisan orderflow:key "<名称>" ONUS-ONT --write` 生成）。登录时输入的名字随每次修改送到 WMS，记录是谁改的。
- 仓库对应：页面 `ONT` / `CHINO` ↔ WMS `ONUS-ONT` / `ONUS-Chino`。
- 部署：在测试 WMS 主机上运行后端仓库的 `bash testenv/deploy_orderflow_preview.sh`，会拉 `wms-integration` 分支，构建后放到 http://10.0.0.183:8080/orderflow/。WMS 菜单 Outbound 下的 Orderflow 页面就是用 iframe 打开这里。

## 测试
- `node --test tests/*.test.mjs`（同步、看板数字、预览桥接、发货日期）
- 浏览器点击测试在 `tests/e2e/`（`npm test`，`fake-apps-script.mjs` 模拟后端）
- 改了页面：`python3 tests/e2e/help_shots.py` 重拍说明截图，`python3 tests/e2e/help_check.py` 检查
- 改了 WMS 那一侧的 API，同时跑后端的 `bash testenv/phpunit.sh --filter Orderflow`
