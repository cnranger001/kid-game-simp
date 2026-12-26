# 认字大冒险 · 在线后端

## 一、在线学习后端（默认，`game-server.js`）

把学习数据（学生/进度/错题/统计/历史/标签/例词例句/上次学习学生）从浏览器 localStorage
**迁到后端 SQLite**，前端与 `/api/state` 同端口托管：

```bash
node --experimental-sqlite server/game-server.js    # Node ≥ 22.5
# 打开 http://localhost:3000
```

- 托管前端 `index.html` + 状态接口：
  | 接口 | 说明 |
  |---|---|
  | `GET  /api/health`  | 健康检查 |
  | `GET  /api/state`   | 前端启动拉取整份学习存档（JSON blob） |
  | `PUT  /api/state`   | 前端防抖后整档保存（body: `{root, tags, edits, last}`） |
- 数据库：`server/data/game.db`（SQLite）。可整体随目录部署/备份。
- 前端会自动探测：能连 `/api/state` 就用后端为数据源（不再写 localStorage）；连不上（离线/纯静态/测试）退回本地 localStorage。

## 二、数据中心备份服务（可选，`server.js`）

见下文（家长设置 → 数据中心 → 服务器备份用）。

---

# 数据中心备份服务（Data Hub Backup Server · 可选）

「认字大冒险」学习网站的**可选**数据中台——把「家长设置 → 数据中心」的备份上传到自己的机器做长期存档。

主数据中台（KPI/表格/查询/导入/CSV/Excel/全量 ZIP 下载）已经合并到学习网站本体里，就在 **家长设置 → 🗄️ 数据中心** 入口，不需要此服务。

只有在下面场景才需要启动本服务：
- 想把孩子的全部学习数据（学生/标签/字库/答题记录…）定期上传到自己的机器做长期备份
- 换电脑后想从自己的服务器拉回历史存档
- 给同一局域网的多台设备共享一份学生档案

> 数据全部存在本机 SQLite 文件里，不上云、不联网。

## 启动

```bash
# 在本目录下（kid-game-simp/server/）
node --experimental-sqlite server.js     # Node ≥ 22.5 推荐
# 打开 http://localhost:3000
```

零第三方依赖：只用了 `node:http` + `node:sqlite`（Node 22.5+ 自带），不需 `npm install`。

## 接口（给前端用）

| 接口 | 说明 |
|---|---|
| `GET  /api/health`              | 健康检查，返回 `{ok:true, tables:N}` |
| `POST /api/backup`              | 上传一份完整备份（body: `{name, payload}`） |
| `GET  /api/backups`             | 列出已上传的所有备份 |
| `GET  /api/backup/:id`          | 下载某一份备份（返回原始 JSON） |
| `GET  /api/tables`              | 列出所有数据表 |
| `GET  /api/tables/:name`        | 表结构 + 字段 |
| `GET  /api/tables/:name/rows?...` | 查数据，支持 `page/size/q/sort/filter` |
| `GET  /api/tables/:name/export?format=csv\|xlsx\|json` | 单表导出 |
| `GET  /api/export/all.zip`      | 全量 ZIP（含每表 csv + json + 数据字典 + 全量 Excel + 原始 .db） |
| `GET  /api/export/all.xlsx`     | 全量 Excel |
| `GET  /api/query?...`             | SELECT 查询（默认只读） |

## 在游戏里启用

进入「家长设置 → 数据中心 → 📦 数据下载」，底部「☁️ 服务器备份（可选）」填入 `http://localhost:3000`，点「保存地址」即可上传 / 列出 / 下载。

## 数据库文件

`data/hub.db`（SQLite 单文件）。可以直接复制、压缩、随整机备份带走。

## 冒烟测试

```bash
node smoke-test.js   # 52 项接口断言
node ui-test.js     # 30 项前端渲染
```

不需要再以独立项目方式运行——它现在是学习网站的可选附件，跟着 `kid-game-simp/` 走。