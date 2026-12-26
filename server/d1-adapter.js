/* 数据层适配器：Cloudflare D1 (REST API) + 本地 node:sqlite 回退
 *
 * 对外暴露与 node:sqlite 的 DatabaseSync 一致、但全部为异步的方法：
 *   await db.exec(sql)
 *   await db.prepare(sql).get(...args)   → 单行对象或 undefined
 *   await db.prepare(sql).all(...args)   → 行数组
 *   await db.prepare(sql).run(...args)   → { lastInsertRowid, changes }
 *
 * 当同时提供 CF_ACCOUNT_ID / CF_DB_ID / CF_API_TOKEN 时走 Cloudflare D1；
 * 否则回退到本地 SQLite（便于本地开发和断网应急）。
 */
const fs = require('fs');
const path = require('path');

// 从 server/.env.local 读取本地凭据（该文件不入库、不随代码提交到 GitHub）。
// 已通过环境变量注入的优先级更高；凭据只在本机/部署沙盒内保存。
(function loadLocalEnv(){
  try{
    const f = path.join(__dirname, '.env.local');
    if(!fs.existsSync(f)) return;
    for(const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)){
      const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
      if(m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
    }
  }catch(e){}
})();

const CF_ACCOUNT_ID = process.env.CF_ACCOUNT_ID || '';
const CF_DB_ID = process.env.CF_DB_ID || '';
const CF_API_TOKEN = process.env.CF_API_TOKEN || '';
const USE_D1 = !!(CF_ACCOUNT_ID && CF_DB_ID && CF_API_TOKEN);
const D1_URL = `https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/d1/database/${CF_DB_ID}/query`;

const norm = v => (v === undefined ? null : v);

/* ---------- Cloudflare D1 后端 ---------- */
async function d1Query(sql, params = [], tries = 4) {
  const body = JSON.stringify({ sql, params: params.map(norm) });
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const resp = await fetch(D1_URL, {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + CF_API_TOKEN, 'Content-Type': 'application/json' },
        body,
        signal: AbortSignal.timeout(30000)
      });
      const j = await resp.json();
      if (!j.success) throw new Error('D1 API: ' + JSON.stringify(j.errors || j));
      const results = [];
      let meta = {};
      for (const item of (j.result || [])) {
        if (!item.success) throw new Error('D1 stmt: ' + JSON.stringify(item));
        if (Array.isArray(item.results)) results.push(...item.results);
        if (item.meta) meta = item.meta;
      }
      return { results, meta };
    } catch (e) {
      lastErr = e;
      if (i === tries - 1) break;
      await new Promise(r => setTimeout(r, 250 * (i + 1)));
    }
  }
  throw lastErr;
}

const d1db = {
  async exec(sql) {
    // D1 一次请求可执行多条分号分隔语句；逐条发送以兼容所有 DDL
    const stmts = sql.split(';').map(s => s.trim()).filter(Boolean);
    for (const s of stmts) {
      try { await d1Query(s, []); }
      catch (e) {
        // PRAGMA / 已存在索引等非致命语句忽略
        if (/PRAGMA|already exists|index/i.test(s) || /already exists/i.test(String(e.message))) continue;
        throw e;
      }
    }
    return { changes: 0 };
  },
  prepare(sql) {
    return {
      async get(...args) {
        const { results } = await d1Query(sql, args);
        return results.length ? results[0] : undefined;
      },
      async all(...args) {
        const { results } = await d1Query(sql, args);
        return results;
      },
      async run(...args) {
        const { meta } = await d1Query(sql, args);
        return { lastInsertRowid: meta.last_row_id, changes: meta.changes };
      }
    };
  }
};

/* ---------- 本地 node:sqlite 回退 ---------- */
let localDb = null;
function getLocal() {
  if (localDb) return localDb;
  const { DatabaseSync } = require('node:sqlite');
  const SRC_DB = path.join(__dirname, 'data', 'game.db');
  let dbPath = SRC_DB;
  if (process.env.GAME_DB) dbPath = process.env.GAME_DB;
  else {
    try {
      const dir = path.join(require('os').homedir() || process.env.HOME || process.env.USERPROFILE || '', '.kid-game-simp');
      if (dir) {
        fs.mkdirSync(dir, { recursive: true });
        const target = path.join(dir, 'game.db');
        if (fs.existsSync(target)) dbPath = target;
        else if (fs.existsSync(SRC_DB)) {
          const s = new DatabaseSync(SRC_DB);
          try { s.exec("VACUUM INTO '" + target.replace(/'/g, "''") + "'"); } catch (e) { fs.copyFileSync(SRC_DB, target); }
          s.close();
          dbPath = target;
        }
      }
    } catch (e) {}
  }
  localDb = new DatabaseSync(dbPath);
  try { localDb.exec('PRAGMA journal_mode = WAL'); } catch (e) {}
  console.log('[db] 本地回退 SQLite: ' + dbPath);
  return localDb;
}
const localAdapter = {
  async exec(sql) { return getLocal().exec(sql); },
  prepare(sql) {
    return {
      async get(...args) { return getLocal().prepare(sql).get(...args); },
      async all(...args) { return getLocal().prepare(sql).all(...args); },
      async run(...args) { return getLocal().prepare(sql).run(...args); }
    };
  }
};

module.exports = { db: USE_D1 ? d1db : localAdapter, USE_D1, backend: USE_D1 ? 'Cloudflare D1' : 'local SQLite' };
