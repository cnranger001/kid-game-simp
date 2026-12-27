/* 认字大冒险 · 在线后端（Game Server）
 * 用途：让「认字大冒险」学习网站的数据不再只存浏览器 localStorage，
 *       而是存到后端的 SQLite 数据库里（学生/进度/错题/统计/历史/标签/例词例句/上次学习学生）。
 *
 * 数据库后端：默认 Cloudflare D1（通过 REST API 读写云上 SQLite，凭据走环境变量
 *   CF_ACCOUNT_ID / CF_DB_ID / CF_API_TOKEN）；未配置凭据时回退到本地 node:sqlite。
 * 零第三方依赖：只用 node:http + node:sqlite（回退用）+ 内置 fetch（D1 用）。
 * 同时托管前端 index.html（kid-game-simp 根目录）与 /api/* 状态接口，单端口即可发布。
 *
 * 启动（在 kid-game-simp/ 下）：
 *   node --experimental-sqlite server/game-server.js
 *   然后打开 http://localhost:3000
 */
const http = require('http');
const path = require('path');
const fs = require('fs');
const { db, USE_D1, backend } = require('./d1-adapter');

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const ROOT = path.join(__dirname, '..');                 // kid-game-simp/
const DB_PATH = USE_D1 ? 'Cloudflare D1 (adam_learning)' : 'local SQLite';

/* 所有入库时间统一使用「UI 本地时间」：
 * 优先采用前端传来的本地时间字符串（studyTime / clientTime）；
 * 前端未提供时才回退到服务端本机墙钟时间（用本地 getFullYear() 等，绝不用 toISOString() 的 UTC）。
 * 这样无论后端部署在哪个时区（Cloudflare D1 / 本地 Node），库里存的都是用户界面的本地时间。
 */
function now(clientTime){
  if(typeof clientTime === 'string'){
    const s = clientTime.trim();
    if(/[Zz]$|[+-]\d{2}:?\d{2}$/.test(s)){
      const d = new Date(s);
      if(!isNaN(d.getTime())) return now(d);
    }else{
      const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)/.exec(s);
      if(m) return m[1] + ' ' + (m[2].length === 5 ? m[2] + ':00' : m[2]);
    }
  }
  const d = (clientTime instanceof Date) ? clientTime : new Date();
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' '
       + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}
const getKV = async k => { const r = await db.prepare('SELECT value FROM kv WHERE key=?').get(k); return r ? r.value : null; };
const putKV = async (k, v, ts) => db.prepare(
  'INSERT INTO kv(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at'
).run(k, v, now(ts));

/* 词库列表列（Words.RelatedWords / Words.RelatedIdioms）统一规范化：
   多个条目用「、」分隔、去重、去控制字符、限长，避免各入口写出不同格式 */
function normImp(v){
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') throw new Error('相关字 / 相关成语必须是文本');
  if (v.length > 2000) throw new Error('内容过长（最多 2000 字）');
  const parts = v.replace(/[\u0000-\u001f\u007f]/g, ' ')
    .split(/[、,，/;；\s]+/).map(s => s.trim()).filter(Boolean);
  return [...new Set(parts)].join('、').slice(0, 500);
}
/* Words.Sentences 是句子 / 例词文本：只做安全清洗，不拆分、不去重，保留原标点 */
function normSentence(v){
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') throw new Error('例句必须是文本');
  if (v.length > 2000) throw new Error('内容过长（最多 2000 字）');
  return v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 500);
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8'
};

function sendJSON(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

async function readBody(req, limit) {
  limit = limit || 4 * 1024 * 1024;
  const chunks = [];
  let size = 0;
  for await (const c of req) { chunks.push(c); size += c.length; if (size > limit) throw new Error('body too large'); }
  const raw = Buffer.concat(chunks).toString('utf8');
  try { return raw ? JSON.parse(raw) : {}; } catch (e) { throw new Error('JSON 解析失败'); }
}

// 浏览器/爬虫会主动请求的图标类路径：直接 204 空响应。
// （页面已用内联 SVG data-URI 声明图标，这里只做兜底，避免它们落到下面的 SPA 回退上）
const ICON_PATHS = new Set(['/favicon.ico', '/apple-touch-icon.png', '/apple-touch-icon-precomposed.png']);

// 本地开发 / 备份 / 隐私类路径：一律 404，绝不出现在对外站点上。
// _gen 是测试与截图工具目录（含无头浏览器 profile），*.bak_* 是历史版本备份。
function isPrivatePath(clean) {
  return clean.split('/').filter(Boolean).some(seg => {
    let s = seg;
    try { s = decodeURIComponent(seg); } catch (e) {}
    return s.startsWith('.') || s.toLowerCase() === 'node_modules' ||
      s.toLowerCase() === '_gen' || s.toLowerCase() === '_audit' || /^_prof/i.test(s) ||
      /\.bak($|_|\.)/i.test(s);
  });
}

function serveStatic(res, urlPath) {
  const clean = decodeURIComponent(urlPath.split('?')[0]);
  if (ICON_PATHS.has(clean)) { res.writeHead(204); return res.end(); }
  if (isPrivatePath(clean)) return sendJSON(res, 404, { ok: false, error: 'Not Found' });
  const p = path.join(ROOT, clean);
  // 越界路径（../ 之类）：直接 404，不回退整页
  if (!p.startsWith(path.resolve(ROOT))) return sendJSON(res, 404, { ok: false, error: 'Not Found' });
  try {
    if (fs.statSync(p).isFile()) {
      const ct = MIME[path.extname(p).toLowerCase()] || 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': ct });
      return fs.createReadStream(p).pipe(res);
    }
  } catch (e) {}
  // 带扩展名却找不到 = 缺失的静态资源 → 404。
  // 以前这里会把整份 index.html（2MB+）当 200 回退回去，是 favicon 白下 2.24MB 的根因。
  if (path.extname(clean)) return sendJSON(res, 404, { ok: false, error: 'Not Found' });
  // 其余（无扩展名的前端入口）→ 回退 index.html，保证直接访问域名可用
  const idx = path.join(ROOT, 'index.html');
  if (fs.existsSync(idx)) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return fs.createReadStream(idx).pipe(res); }
  sendJSON(res, 404, { ok: false, error: 'Not Found' });
}

const STATE_KEY = 'game_state_v1';   // 整份学习存档

/* ============================================================
   StudyHistory：学习历史表
   来源：study history.xlsx（Id / KnowledgeType / KnowledgeId / StudyTime / NeedMoreRepetition / UserId）
   约定：
     KnowledgeType  0 = 字    1 = 成语   2/3 = 其它（附件原始数据，保留）
     NeedMoreRepetition 1 = 学习时「没记住」→ 需要重复；0 = 已掌握
     UserId         0 = 钟恩杰   1 = 钟恩禹
   KnowledgeText 为冗余字段（字/成语本体），便于直接阅读与按文本查询。
=========================================================== */
async function initSchema(){
  await db.exec(`CREATE TABLE IF NOT EXISTS kv(key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)`);
  await db.exec(`CREATE TABLE IF NOT EXISTS StudyHistory(
    Id INTEGER PRIMARY KEY AUTOINCREMENT,
    KnowledgeType INTEGER NOT NULL DEFAULT 0,
    KnowledgeId INTEGER NOT NULL DEFAULT 0,
    StudyTime TEXT NOT NULL,
    NeedMoreRepetition INTEGER NOT NULL DEFAULT 0,
    UserId INTEGER NOT NULL DEFAULT 0,
    KnowledgeText TEXT DEFAULT ''
  )`);
  try { await db.exec('CREATE INDEX IF NOT EXISTS idx_sh_user ON StudyHistory(UserId, KnowledgeType, KnowledgeId)'); } catch (e) {}
  try { await db.exec('CREATE INDEX IF NOT EXISTS idx_sh_time ON StudyHistory(StudyTime)'); } catch (e) {}
  // 词库与用户表（与 StudyHistory.KnowledgeId 对齐：type=0→Words.Id，type=1→Idioms.Id）
  await db.exec(`CREATE TABLE IF NOT EXISTS Words(
    Id INTEGER PRIMARY KEY, Name TEXT NOT NULL, Alt TEXT DEFAULT '[]',
    RelatedWords TEXT DEFAULT '', RelatedIdioms TEXT DEFAULT '', Tags TEXT DEFAULT '',
    Pinyin TEXT DEFAULT '', Sentences TEXT DEFAULT '', Level INTEGER,
    LastUpdated TEXT
  )`);
  /* 列名迁移（旧库 → 新库）：
       旧 Sentences 实际存的是相关成语 → 改名为 RelatedIdioms
       旧 Examples  实际存的是例词/例句 → 改名为 Sentences
     必须先改第一列腾出 "Sentences" 这个名字，再改第二列，否则重名。
     D1 与本地 SQLite 都支持 ALTER TABLE ... RENAME COLUMN。 */
  try {
    const names = (await db.prepare('PRAGMA table_info(Words)').all()).map(c => c.name);
    if (names.includes('Examples') && names.includes('Sentences') && !names.includes('RelatedIdioms')) {
      await db.exec('ALTER TABLE Words RENAME COLUMN Sentences TO RelatedIdioms');
      await db.exec('ALTER TABLE Words RENAME COLUMN Examples TO Sentences');
      console.log('[db] Words 列已改名：Sentences→RelatedIdioms、Examples→Sentences');
    }
  } catch (e) { console.error('[db] Words 列名迁移失败:', e && e.message ? e.message : e); }
  // 旧库缺列时自动补齐（LastUpdated 记录最后一次插入 / 更新的 UI 本地时间 YYYY-MM-DD HH:MM:SS）
  try {
    const cols = (await db.prepare('PRAGMA table_info(Words)').all()).map(c => c.name);
    for (const [col, def] of [['RelatedIdioms', "TEXT DEFAULT ''"], ['Sentences', "TEXT DEFAULT ''"], ['LastUpdated', 'TEXT']]) {
      if (!cols.includes(col)) {
        await db.exec('ALTER TABLE Words ADD COLUMN ' + col + ' ' + def);
        console.log('[db] Words 表已补充 ' + col + ' 列');
      }
    }
  } catch (e) { /* 并发启动 / 已存在列则忽略 */ }
  try { await db.exec('CREATE INDEX IF NOT EXISTS idx_words_name ON Words(Name)'); } catch (e) {}
  await db.exec(`CREATE TABLE IF NOT EXISTS Idioms(
    Id NUMERIC PRIMARY KEY, Word TEXT NOT NULL, Pinyin TEXT DEFAULT '',
    Tags TEXT DEFAULT '', Note TEXT DEFAULT '', RelatedIdioms TEXT DEFAULT '', Alt TEXT DEFAULT ''
  )`);
  try { await db.exec('CREATE INDEX IF NOT EXISTS idx_idioms_word ON Idioms(Word)'); } catch (e) {}
  await db.exec(`CREATE TABLE IF NOT EXISTS Users(
    Id INTEGER PRIMARY KEY, Name TEXT NOT NULL, Birthday TEXT DEFAULT '',
    Gender TEXT DEFAULT '', StudentKey TEXT DEFAULT '', CreatedAt INTEGER DEFAULT 0,
    IsActive INTEGER DEFAULT 0, State TEXT DEFAULT ''
  )`);
}

const SEED_PATH = path.join(__dirname, 'data', 'study_history_seed.json');
const shCount = async () => { const r = await db.prepare('SELECT COUNT(*) AS n FROM StudyHistory').get(); return r ? r.n : 0; };
const WRITE_LIMIT_RE = /free tier|rows written|rate limit|quota|429|too many|limit exceeded|write limit/i;
let seedImportAlert = null; // 最近一次种子导入的告警状态，暴露在 /api/health 便于核查

async function shSeedIfEmpty(){
  try{
    if(await shCount() > 0){ seedImportAlert = { ran: false, reason: 'already-populated' }; return 0; }
    if(!fs.existsSync(SEED_PATH)){ seedImportAlert = { ran: false, reason: 'seed-file-missing' }; return 0; }
    const arr = JSON.parse(fs.readFileSync(SEED_PATH, 'utf8'));
    if(!Array.isArray(arr) || !arr.length){ seedImportAlert = { ran: false, reason: 'seed-empty' }; return 0; }
    // 分批插入（D1 不支持交互式 BEGIN/COMMIT，且单条 SQL 有长度限制）
    // 失败不再静默吞掉：逐批收集并即时告警，结束时汇总缺失条数与疑似写入限额
    const ins = db.prepare('INSERT OR IGNORE INTO StudyHistory(Id,KnowledgeType,KnowledgeId,StudyTime,NeedMoreRepetition,UserId,KnowledgeText) VALUES(?,?,?,?,?,?,?)');
    const failures = [];
    const started = now();
    for(let i = 0; i < arr.length; i += 100){
      const chunk = arr.slice(i, i + 100);
      const before = failures.length;
      await Promise.all(chunk.map(async r => {
        try { await ins.run(r[0], r[1], r[2], r[3], r[4], r[5], r[6] || ''); }
        catch (e) { failures.push({ id: r[0], text: r[6] || '', error: e && e.message ? e.message : String(e) }); }
      }));
      if(failures.length > before){
        const msg = failures[before].error;
        console.error('⚠️ [SEED ALERT] StudyHistory 导入第 ' + (i / 100 + 1) + ' 批出现 ' + (failures.length - before) + ' 条写入失败（Id ' + chunk[0][0] + '~' + chunk[chunk.length - 1][0] + '）: ' + msg.slice(0, 300));
      }
    }
    const n = await shCount();
    const missing = arr.length - n;
    const errCounts = {};
    for(const f of failures){ const k = f.error.slice(0, 160); errCounts[k] = (errCounts[k] || 0) + 1; }
    const topErrors = Object.entries(errCounts).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([message, count]) => ({ count, message }));
    const writeLimitSuspected = failures.some(f => WRITE_LIMIT_RE.test(f.error));
    const ok = failures.length === 0 && missing === 0;
    seedImportAlert = {
      ran: true, ok, expected: arr.length, imported: n, missing,
      insertErrors: failures.length, writeLimitSuspected, topErrors,
      sampleFailedIds: failures.slice(0, 20).map(f => f.id),
      started, finished: now()
    };
    if(ok){
      console.log('  StudyHistory 已从附件导入 ' + n + ' 条历史记录（无失败）');
    }else{
      console.error('⚠️ [SEED ALERT] StudyHistory 导入不完整！expected=' + arr.length + ' imported=' + n + ' missing=' + missing + ' insertErrors=' + failures.length + (writeLimitSuspected ? ' [疑似 D1 免费额度写入限制]' : ''));
      if(topErrors.length) console.error('  失败原因样本: ' + JSON.stringify(topErrors));
      if(seedImportAlert.sampleFailedIds.length) console.error('  失败行 Id 样本: ' + seedImportAlert.sampleFailedIds.join(','));
      console.error('  请核查 D1 写入额度并重试导入，避免学习数据缺失。');
    }
    return n;
  }catch(e){ seedImportAlert = { ran: true, ok: false, fatalError: e && e.message ? e.message : String(e) }; console.error('⚠️ [SEED ALERT] StudyHistory 导入失败', e.message); return 0; }
}

/* 学习历史接口 ------------------------------------------------ */
function shRow(r){
  return { Id: r.Id, KnowledgeType: r.KnowledgeType, KnowledgeId: r.KnowledgeId,
           StudyTime: r.StudyTime, NeedMoreRepetition: r.NeedMoreRepetition,
           UserId: r.UserId, KnowledgeText: r.KnowledgeText || '' };
}
/* ============================================================
   AI 故事
   GET  /api/story/material?userId=1&n=50
        → 最近「需要重复」的字 + 成语（按学习时间混合、去重），以及该学生学过的字（用于判断要不要标拼音）
   POST /api/story/ai
        → 调大模型编故事；没配 AI_API_KEY 时返回 {ok:false,reason:'no-key'}，前端改用内置引擎
============================================================ */
async function shLatestNeed(uid, kt, nmr, limit){
  const latest = 'SELECT MAX(Id) AS mid FROM StudyHistory WHERE UserId=? AND KnowledgeType=? GROUP BY KnowledgeType, KnowledgeId, KnowledgeText';
  const sql = 'SELECT h.* FROM StudyHistory h JOIN (' + latest + ') m ON h.Id = m.mid ' +
              'WHERE h.NeedMoreRepetition = ? ORDER BY h.StudyTime DESC, h.Id DESC LIMIT ?';
  const seen = {}, out = [];
  (await db.prepare(sql).all(uid, kt, nmr, limit)).map(shRow).forEach(function(r){
    const k = String(r.KnowledgeText || ('#' + r.KnowledgeId));
    if(seen[k]) return;
    seen[k] = 1; out.push(r);
  });
  return out;
}
async function shLatestNeedCount(uid, kt, nmr){
  const latest = 'SELECT MAX(Id) AS mid FROM StudyHistory WHERE UserId=? AND KnowledgeType=? GROUP BY KnowledgeType, KnowledgeId, KnowledgeText';
  const sql = 'SELECT COUNT(*) AS n FROM StudyHistory h JOIN (' + latest + ') m ON h.Id = m.mid WHERE h.NeedMoreRepetition = ?';
  const r = await db.prepare(sql).all(uid, kt, nmr);
  return (r && r[0]) ? r[0].n : 0;
}
async function handleStoryMaterial(req, res, u){
  const q = u.searchParams;
  const uid = parseInt(q.get('userId'), 10) || 0;
  let n = parseInt(q.get('n'), 10); if(isNaN(n) || n < 1) n = 50;
  if(n > 300) n = 300;
  const pick = Math.min(n * 5 + 50, 3000);
  const cr = (await shLatestNeed(uid, 0, 1, pick)).map(function(r){ return { type:0, text:String(r.KnowledgeText||'').trim().slice(0,1), id:r.KnowledgeId, time:r.StudyTime }; }).filter(function(x){ return !!x.text; });
  // 历史成语记录很多只存了 KnowledgeId、文本为空 → 保留 id，交给前端按 id 回查词库
  const ir = (await shLatestNeed(uid, 1, 1, pick)).map(function(r){ return { type:1, text:String(r.KnowledgeText||'').trim(), id:r.KnowledgeId, time:r.StudyTime }; })
    .filter(function(x){ return !!x.text || Number(x.id) > 0; });
  // 字和成语各占一半（一类不够时用另一类补齐），保证故事里两类都出现；
  // idiom=0：用户不勾「加入成语」，名额全部让给单字
  const noIdiom = q.get('idiom') === '0';
  const nC = noIdiom ? n : Math.ceil(n / 2), nI = noIdiom ? 0 : n - nC;
  // 多给候选：成语的历史记录很多只有 Id、且部分 Id 不在当前 964 条词库里，前端解析后才算数
  const chars  = cr.slice(0, Math.min(nC * 3 + 30, 600));
  const idioms = noIdiom ? [] : ir.slice(0, Math.min(nI * 8 + 40, 600));
  const items = chars.concat(idioms).sort(function(a,b){ return a.time < b.time ? 1 : (a.time > b.time ? -1 : 0); });
  let known = [];
  try{
    known = (await db.prepare('SELECT DISTINCT KnowledgeText AS t FROM StudyHistory WHERE UserId=? AND KnowledgeType=0').all(uid))
      .map(function(r){ return String(r.t || '').trim(); }).filter(Boolean);
  }catch(e){}
  return sendJSON(res, 200, {
    ok: true, userId: uid, n: n,
    want: { char: nC, idiom: nI },
    items: items,
    chars:  chars,
    idioms: idioms,
    known: known,
    totalChar: await shLatestNeedCount(uid, 0, 1),
    totalIdiom: await shLatestNeedCount(uid, 1, 1)
  });
}
const AI_KEY  = process.env.AI_API_KEY  || '';
const AI_BASE = (process.env.AI_API_BASE || 'https://api.openai.com/v1').replace(/\/+$/, '');
const AI_MODEL = process.env.AI_MODEL || 'gpt-4o-mini';
function handleStoryAI(req, res, u){
  if(req.method !== 'POST') return sendJSON(res, 200, { ok:false, reason:'no-key' });
  return readBody(req).then(function(b){
    if(!AI_KEY) return sendJSON(res, 200, { ok:false, reason:'no-key' });
    const name  = String((b && b.name) || '小朋友').slice(0, 12);
    const chars = (b && Array.isArray(b.chars))  ? b.chars.map(function(x){ return String(x||'').trim(); }).filter(Boolean).slice(0, 200) : [];
    const idioms= (b && Array.isArray(b.idioms)) ? b.idioms.map(function(x){ return String(x||'').trim(); }).filter(Boolean).slice(0, 100) : [];
    if(!chars.length && !idioms.length) return sendJSON(res, 200, { ok:false, reason:'empty' });
    const cover = Math.min(100, Math.max(10, parseInt((b && b.cover), 10) || 60));
    const wlen  = Math.min(1200, Math.max(60, parseInt((b && b.words), 10) || 200));   // 每篇目标字数（默认 200）
    const prev  = String((b && b.prev) || '').slice(0, 90);                            // 上一版故事的开头
    const sys = '你是一位会讲故事的语文老师，擅长给 6-10 岁的孩子写有趣的短故事。\n'
      + '要求：\n'
      + '①最重要的是「好看好玩」：有悬念、有小意外、有小对话，主角有情绪变化（好奇→紧张→开心），读完像看了一集动画片，'
      + '绝不能把字词排成干巴巴的清单，也不要写成流水账；\n'
      + '②写一个情节连贯的完整故事：开头（起因）—经过（遇到点小波折）—结尾（有收获），2-4 段，正文控制在 ' + wlen + ' 字以内（大约 ' + Math.max(60, Math.round(wlen * 0.7)) + '-' + wlen + ' 字）；\n'
      + '③给出的字词里，挑出你能自然用上的大约 ' + cover + '%（至少一半）就够了。用不上的直接不用，'
      + '千万不要为了凑数硬塞——宁可少用几个，也绝不能让故事变生硬；\n'
      + '④成语出现的那一两句，内容必须真的就是这个成语的意思（可以让角色真的遇到那种情况），并用「」括起来；\n'
      + '⑤严禁使用「这就叫…」「这就可以用…」「这让他想到…」「这就该用…」这类承接上一句的说法——前一个词和这个成语通常毫无关系，连起来会非常荒唐；\n'
      + '⑥每个汉字后面括号里是建议使用的词语，尽量把字放进这样的词语里，不要单蹦一个字；\n'
      + '⑦句子短一点、口语化、有画面感，适合大声朗读；\n'
      + '⑧不写拼音、不写注释、不加小标题、不用编号，直接输出故事正文；\n'
      + (prev ? '⑨用户是在按「换一个故事」要一篇全新的故事：若下面给了「上一篇的开头」，这一篇必须明显不同——'
        + '换一个地点、起因和小波折，绝不能沿用上一篇的开头、场景或结尾，也不能只是换几个字重排；\n' : '');
    let usr = '故事的小主角叫' + name + '。\n'
      + '情节可以自己想，比如：' + name + '在阁楼/森林/雨后的小镇/爷爷的旧本子里发现了一件奇怪的东西，'
      + '一路上遇到几个没记住的字和成语，中间出点小状况（迷路、吓一跳、东西掉了、和小伙伴闹别扭），最后靠认字解决了问题。\n';
    if(prev) usr += '「上一篇的开头」是：' + prev + '。\n这篇请写一个和它明显不同的新故事（换地点/起因/小波折）。\n';
    usr += (chars.length  ? '下面这些汉字，挑你用得上的写进故事里（大约用 ' + cover + '% 就行）：' + chars.join('、') + '\n' : '')
      + (idioms.length ? '下面这些成语，挑你用得上的写进故事里（大约用 ' + cover + '% 就行，用「」标出）：' + idioms.join('、') + '\n' : '')
      + '记住：故事好看第一、控制在 ' + wlen + ' 字以内、字词用到一半以上就够了，用不上的不用管。现在开始写，只输出故事正文。';
    const ctrl = new AbortController();
    const timer = setTimeout(function(){ try{ ctrl.abort(); }catch(e){} }, 90000);
    return fetch(AI_BASE + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + AI_KEY },
      body: JSON.stringify({ model: AI_MODEL, messages: [{ role:'system', content: sys }, { role:'user', content: usr }], temperature: 0.9 }),
      signal: ctrl.signal
    }).then(function(r){ return r.json(); }).then(function(j){
      clearTimeout(timer);
      let txt = '';
      try{ txt = (((j || {}).choices || [])[0] || {}).message.content || ''; }catch(e){}
      txt = String(txt || '').trim();
      if(!txt) return sendJSON(res, 200, { ok:false, reason:'empty-resp' });
      return sendJSON(res, 200, { ok:true, text: txt, model: AI_MODEL });
    }).catch(function(e){
      clearTimeout(timer);
      return sendJSON(res, 200, { ok:false, reason: 'fail', detail: String((e && e.message) || e) });
    });
  }).catch(function(){ return sendJSON(res, 200, { ok:false, reason:'bad-body' }); });
}
async function handleStudy(req, res, u){
  const q = u.searchParams;
  if(req.method === 'POST'){
    return readBody(req).then(async b => {
      const kt = parseInt(b.knowledgeType, 10) || 0;
      const kid = parseInt(b.knowledgeId, 10) || 0;
      const nmr = (b.needMoreRepetition === true || b.needMoreRepetition === 1 || b.needMoreRepetition === '1') ? 1 : 0;
      const uid = parseInt(b.userId, 10) || 0;
      const text = typeof b.knowledgeText === 'string' ? b.knowledgeText.slice(0, 32) : '';
      const time = now(b.studyTime);
      const info = await db.prepare('INSERT INTO StudyHistory(KnowledgeType,KnowledgeId,StudyTime,NeedMoreRepetition,UserId,KnowledgeText) VALUES(?,?,?,?,?,?)').run(kt, kid, time, nmr, uid, text);
      const row = await db.prepare('SELECT * FROM StudyHistory WHERE Id=?').get(info.lastInsertRowid);
      return sendJSON(res, 200, { ok: true, row: row ? shRow(row) : null });
    }).catch(e => sendJSON(res, 400, { ok: false, error: e.message }));
  }
  if(req.method === 'DELETE'){
    const id = parseInt(q.get('id'), 10);
    if(!id) return sendJSON(res, 400, { ok: false, error: '缺 id' });
    await db.prepare('DELETE FROM StudyHistory WHERE Id=?').run(id);
    return sendJSON(res, 200, { ok: true, deleted: id });
  }
  /* GET /api/study/history?userId=0&type=0&id=123&text=局&limit=60
     → 某一个字/成语的全部学习记录（从新到旧），用于「历史」浮层 */
  if(q.get('hist') === '1' || u.pathname === '/api/study/history'){
    const uid = parseInt(q.get('userId'), 10) || 0;
    const kt = parseInt(q.get('type'), 10) || 0;
    const kid = parseInt(q.get('id'), 10) || 0;
    const txt = String(q.get('text') || '').slice(0, 32);
    const limit = Math.min(parseInt(q.get('limit'), 10) || 60, 500);
    let sql, args;
    if(txt && kid > 0){
      sql = 'SELECT * FROM StudyHistory WHERE UserId=? AND KnowledgeType=? AND (KnowledgeText=? OR KnowledgeId=?) ORDER BY Id DESC LIMIT ?';
      args = [uid, kt, txt, kid, limit];
    }else if(txt){
      sql = 'SELECT * FROM StudyHistory WHERE UserId=? AND KnowledgeType=? AND KnowledgeText=? ORDER BY Id DESC LIMIT ?';
      args = [uid, kt, txt, limit];
    }else{
      sql = 'SELECT * FROM StudyHistory WHERE UserId=? AND KnowledgeType=? AND KnowledgeId=? ORDER BY Id DESC LIMIT ?';
      args = [uid, kt, kid, limit];
    }
    const rows = (await db.prepare(sql).all(...args)).map(shRow);
    return sendJSON(res, 200, {
      ok: true, userId: uid, type: kt, id: kid, text: txt,
      count: rows.length, rows: rows
    });
  }
  /* GET /api/study/recent?userId=0&type=0&need=1&limit=30
     → 最近需要复习的知识点：每个知识点（KnowledgeType+KnowledgeId+KnowledgeText）只取「最近一次记录」，
       只保留 NeedMoreRepetition 命中的（默认 =1 需要重复），按 StudyTime 从新到旧。 */
  if(q.get('recent') === '1' || u.pathname === '/api/study/recent'){
    const uid = parseInt(q.get('userId'), 10) || 0;
    const kt = parseInt(q.get('type'), 10) || 0;
    const nd = q.get('need');
    const nmr = (nd === null || nd === '' || nd === '1' || nd === 'true') ? 1 : 0;
    let n = parseInt(q.get('limit'), 10);                 // 0 / 空 = 全部（上限 1000）
    if(isNaN(n) || n < 0) n = 0;
    if(n > 1000) n = 1000;
    // 每个知识点最近一次记录的 Id
    const latest = 'SELECT MAX(Id) AS mid FROM StudyHistory WHERE UserId=? AND KnowledgeType=? GROUP BY KnowledgeType, KnowledgeId, KnowledgeText';
    const sql = 'SELECT h.* FROM StudyHistory h JOIN (' + latest + ') m ON h.Id = m.mid ' +
                'WHERE h.NeedMoreRepetition = ? ORDER BY h.StudyTime DESC, h.Id DESC LIMIT ?';
    // 同一个字/成语可能既有 KnowledgeId 也有后来补的 Id，多取一些再去重，保证凑满 n 条
    // n=0 时按 1000 条取（即「全部」）
    const rows = (await db.prepare(sql).all(uid, kt, nmr, n ? Math.min(n * 5, 5000) : 5000)).map(shRow);
    const seen = {}, out = [];
    rows.forEach(function(r){
      const k = String(r.KnowledgeText || ('#' + r.KnowledgeId));
      if(seen[k]) return;
      seen[k] = 1; out.push(r);
    });
    const take = n ? out.slice(0, n) : out;
    /* 待复习总数：单独统计，不受这次取多少条影响 */
    let totalAll = take.length;
    try{
      const cntSql = 'SELECT COUNT(*) AS n FROM StudyHistory h JOIN (' + latest + ') m ON h.Id = m.mid WHERE h.NeedMoreRepetition = ?';
      const cr = await db.prepare(cntSql).all(uid, kt, nmr);
      if(cr && cr[0]) totalAll = cr[0].n;
    }catch(e){}
    return sendJSON(res, 200, {
      ok: true, userId: uid, type: kt, need: nmr,
      total: totalAll,                   // 该学生该类型「待复习」知识点总数
      count: take.length,
      rows: take
    });
  }
  // GET /api/study/status?userId=1&type=0  → 每个知识点最近一次状态 + 累计次数
  if(q.get('status') === '1' || u.pathname === '/api/study/status'){
    const uid = parseInt(q.get('userId'), 10) || 0;
    const kt = q.get('type');
    const where = ['UserId=?']; const args = [uid];
    if(kt !== null && kt !== ''){ where.push('KnowledgeType=?'); args.push(parseInt(kt, 10) || 0); }
    const rows = await db.prepare('SELECT KnowledgeId, KnowledgeText, NeedMoreRepetition, StudyTime, COUNT(*) AS n, MAX(Id) AS lastId FROM StudyHistory WHERE ' + where.join(' AND ') + ' GROUP BY KnowledgeId, KnowledgeText').all(...args);
    const map = {};
    rows.forEach(r => { map[r.KnowledgeId + '|' + (r.KnowledgeText || '')] = { nmr: r.NeedMoreRepetition, time: r.StudyTime, n: r.n, lastId: r.lastId }; });
    return sendJSON(res, 200, { ok: true, map });
  }
  // GET /api/study/summary?userId=1
  if(q.get('summary') === '1'){
    const uid = parseInt(q.get('userId'), 10) || 0;
    const g = await db.prepare('SELECT KnowledgeType, NeedMoreRepetition, COUNT(*) AS n FROM StudyHistory WHERE UserId=? GROUP BY KnowledgeType, NeedMoreRepetition').all(uid);
    const out = { total: 0, mastered: 0, needRepeat: 0, byType: {} };
    g.forEach(r => {
      out.total += r.n;
      if(r.NeedMoreRepetition) out.needRepeat += r.n; else out.mastered += r.n;
      const k = 'type' + r.KnowledgeType;
      out.byType[k] = out.byType[k] || { total: 0, mastered: 0, needRepeat: 0 };
      out.byType[k].total += r.n;
      if(r.NeedMoreRepetition) out.byType[k].needRepeat += r.n; else out.byType[k].mastered += r.n;
    });
    /* distinct：按「知识点」（KnowledgeType + KnowledgeId + KnowledgeText）去重后的数量
       learned  = 学过的知识点个数（= 已学习）
       mastered = 最近一次记录为「已掌握」的知识点个数
       needRepeat = 最近一次记录为「需要重复」的知识点个数 */
    out.distinct = {};
    try{
      const dl = await db.prepare('SELECT KnowledgeType AS kt, COUNT(*) AS n FROM (SELECT KnowledgeType, KnowledgeId, KnowledgeText FROM StudyHistory WHERE UserId=? GROUP BY KnowledgeType, KnowledgeId, KnowledgeText) GROUP BY KnowledgeType').all(uid);
      dl.forEach(r => {
        const k = 'type' + r.kt;
        out.distinct[k] = out.distinct[k] || { learned: 0, mastered: 0, needRepeat: 0 };
        out.distinct[k].learned = r.n;
      });
      const dm = await db.prepare(
        'SELECT h.KnowledgeType AS kt, ' +
        ' SUM(CASE WHEN h.NeedMoreRepetition=0 THEN 1 ELSE 0 END) AS m, ' +
        ' SUM(CASE WHEN h.NeedMoreRepetition<>0 THEN 1 ELSE 0 END) AS r ' +
        'FROM StudyHistory h JOIN (SELECT MAX(Id) AS mid FROM StudyHistory WHERE UserId=? GROUP BY KnowledgeType, KnowledgeId, KnowledgeText) m ON h.Id=m.mid ' +
        'GROUP BY h.KnowledgeType').all(uid);
      dm.forEach(r => {
        const k = 'type' + r.kt;
        out.distinct[k] = out.distinct[k] || { learned: 0, mastered: 0, needRepeat: 0 };
        out.distinct[k].mastered = r.m || 0;
        out.distinct[k].needRepeat = r.r || 0;
      });
      out.distinct.learned = 0; out.distinct.mastered = 0; out.distinct.needRepeat = 0;
      for(const k in out.distinct){
        if(!/^type\d+$/.test(k)) continue;
        out.distinct.learned += out.distinct[k].learned;
        out.distinct.mastered += out.distinct[k].mastered;
        out.distinct.needRepeat += out.distinct[k].needRepeat;
      }
    }catch(e){ out.distinct = {}; }
    return sendJSON(res, 200, { ok: true, summary: out });
  }
  // GET /api/study?userId=&type=&id=&limit=200
  const uid = q.get('userId'); const kt = q.get('type'); const kid = q.get('id');
  const where = []; const args = [];
  if(uid !== null && uid !== ''){ where.push('UserId=?'); args.push(parseInt(uid, 10) || 0); }
  if(kt !== null && kt !== ''){ where.push('KnowledgeType=?'); args.push(parseInt(kt, 10) || 0); }
  if(kid !== null && kid !== ''){ where.push('KnowledgeId=?'); args.push(parseInt(kid, 10) || 0); }
  const limit = Math.min(parseInt(q.get('limit'), 10) || 200, 5000);
  const sql = 'SELECT * FROM StudyHistory' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY Id DESC LIMIT ' + limit;
  const rows = (await db.prepare(sql).all(...args)).map(shRow);
  return sendJSON(res, 200, { ok: true, rows, count: rows.length, total: await shCount() });
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  const p = u.pathname;
  try {
    // 健康检查
    if (p === '/api/health' && req.method === 'GET') return sendJSON(res, 200, { ok: true, service: 'kid-game-backend', time: now(), studyHistory: await shCount(), backend, seedImportAlert });

    // 学习历史
    if (p === '/api/study' || p === '/api/study/status' || p === '/api/study/recent' || p === '/api/study/history') return await handleStudy(req, res, u);

    // AI 故事：素材（最近需要重复的字/成语 + 已学字）
    if (p === '/api/story/material') return await handleStoryMaterial(req, res, u);
    // AI 故事：调用大模型编故事（配置了 AI_API_KEY 才可用；否则返回 no-key 由前端用内置引擎）
    if (p === '/api/story/ai') return handleStoryAI(req, res, u);

    // 读整份存档（前端启动时拉取）
    if (p === '/api/state' && req.method === 'GET') {
      const raw = await getKV(STATE_KEY);
      if (!raw) return sendJSON(res, 200, { ok: true, data: null, message: 'no-saved-state' });
      let data; try { data = JSON.parse(raw); } catch (e) { return sendJSON(res, 200, { ok: true, data: null }); }
      return sendJSON(res, 200, { ok: true, data });
    }

    // 写整份存档（前端防抖后整档上传）
    if (p === '/api/state' && req.method === 'PUT') {
      return readBody(req).then(async body => {
        if (!body || typeof body !== 'object') throw new Error('存档必须是对象');
        // 只保留白名单字段，避免夹带意外内容
        const clean = {};
        ['root', 'tags', 'edits', 'last', 'addReq', 'ji'].forEach(k => { if (body[k] !== undefined) clean[k] = body[k]; });
        await putKV(STATE_KEY, JSON.stringify(clean), body.clientTime || body.savedAt);
        sendJSON(res, 200, { ok: true, saved: Object.keys(clean) });
      }).catch(e => sendJSON(res, 400, { ok: false, error: e.message }));
    }

    /* 词库资料：Words.RelatedWords（相关字）/ Words.RelatedIdioms（相关成语）/ Words.Sentences（例句）
     * 列名规范：原 Sentences 存的是成语 → 已改名 RelatedIdioms；原 Examples 存的是例词/例句 → 已改名 Sentences。
     * 这三列现在是 UI「📥 词库资料」区块与学习模式「例句」的唯一内容源，前端不再读内置的 CHAR_IMP 副本。
     *   GET  → 全量精简清单（含 LastUpdated），前端启动时拉取
     *   POST → 新增一个字（INSERT 时写 LastUpdated）
     *   PUT  → 编辑某个字的三列（省略的列保留原值；UPDATE 时写 LastUpdated），直接写回 D1 Words 表
     * LastUpdated 一律用 UI 本地时间（优先 clientTime，回退服务端本地墙钟），
     * 记录这一行最后一次插入 / 更新的时刻。
     */
    if (p === '/api/words/imp' && req.method === 'GET') {
      const rows = await db.prepare('SELECT Id, Name, RelatedWords, RelatedIdioms, Sentences, LastUpdated FROM Words ORDER BY Id').all();
      return sendJSON(res, 200, { ok: true, table: 'Words', total: rows.length, rows });
    }
    if (p === '/api/words/imp' && req.method === 'POST') {
      return readBody(req).then(async body => {
        if (!body || typeof body !== 'object') throw new Error('参数必须是对象');
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        if (!name) throw new Error('缺少字（name）');
        if (name.length > 8) throw new Error('字太长（最多 8 字）');
        const rw = normImp(body.relatedWords) || '';
        const ri = normImp(body.relatedIdioms !== undefined ? body.relatedIdioms : body.idioms) || '';
        const se = normSentence(body.sentences) || '';
        const dup = await db.prepare('SELECT Id FROM Words WHERE Name=?').get(name);
        if (dup) throw new Error('词库里已经有这个字（Id ' + dup.Id + '）');
        let id;
        if (body.id !== undefined && body.id !== null && body.id !== '') {
          id = Number(body.id);
          if (!Number.isInteger(id) || id <= 0) throw new Error('id 必须是正整数');
          if (await db.prepare('SELECT Id FROM Words WHERE Id=?').get(id)) throw new Error('id 已存在');
        } else {
          const mx = await db.prepare('SELECT COALESCE(MAX(Id), 0) AS m FROM Words').get();
          id = (mx && mx.m ? Number(mx.m) : 0) + 1;
        }
        const stamp = now(body.clientTime);
        await db.prepare('INSERT INTO Words(Id, Name, RelatedWords, RelatedIdioms, Sentences, LastUpdated) VALUES(?,?,?,?,?,?)')
          .run(id, name, rw, ri, se, stamp);
        await putKV('words_imp_updated_at', stamp, body.clientTime);
        return sendJSON(res, 200, { ok: true, row: { Id:id, Name:name, RelatedWords:rw, RelatedIdioms:ri, Sentences:se, LastUpdated:stamp } });
      }).catch(e => sendJSON(res, 400, { ok: false, error: e && e.message ? e.message : String(e) }));
    }
    if (p === '/api/words/imp' && req.method === 'PUT') {
      return readBody(req).then(async body => {
        if (!body || typeof body !== 'object') throw new Error('参数必须是对象');
        const rw = normImp(body.relatedWords);
        const ri = normImp(body.relatedIdioms !== undefined ? body.relatedIdioms : body.idioms);
        const se = normSentence(body.sentences);
        if (rw === undefined && ri === undefined && se === undefined) throw new Error('没有要修改的内容');
        let row;
        if (body.id !== undefined && body.id !== null && body.id !== '') {
          row = await db.prepare('SELECT Id, Name, RelatedWords, RelatedIdioms, Sentences FROM Words WHERE Id=?').get(Number(body.id));
        } else if (typeof body.name === 'string' && body.name.trim()) {
          row = await db.prepare('SELECT Id, Name, RelatedWords, RelatedIdioms, Sentences FROM Words WHERE Name=?').get(body.name.trim().slice(0, 8));
        } else {
          throw new Error('缺少 id 或 name');
        }
        if (!row) throw new Error('词库里没有这个字');
        const nrw = rw === undefined ? (row.RelatedWords || '') : rw;
        const nri = ri === undefined ? (row.RelatedIdioms || '') : ri;
        const nse = se === undefined ? (row.Sentences || '') : se;
        const stamp = now(body.clientTime);
        const out = { Id: row.Id, Name: row.Name, RelatedWords: nrw, RelatedIdioms: nri, Sentences: nse, LastUpdated: stamp };
        await db.prepare('UPDATE Words SET RelatedWords=?, RelatedIdioms=?, Sentences=?, LastUpdated=? WHERE Id=?')
          .run(nrw, nri, nse, stamp, row.Id);
        // 记一份修改戳（value 与 updated_at 都用 UI 本地时间），便于排查最近一次改动
        await putKV('words_imp_updated_at', stamp, body.clientTime);
        return sendJSON(res, 200, { ok: true, row: out });
      }).catch(e => sendJSON(res, 400, { ok: false, error: e && e.message ? e.message : String(e) }));
    }

    // 词库 / 用户表只读接口（数据全部来自 D1）
    if ((p === '/api/words' || p === '/api/idioms' || p === '/api/users') && req.method === 'GET') {
      const q = u.searchParams;
      const table = p === '/api/words' ? 'Words' : (p === '/api/idioms' ? 'Idioms' : 'Users');
      const idKey = table === 'Words' ? 'Id' : (table === 'Idioms' ? 'Id' : 'Id');
      const id = q.get('id');
      const keyword = q.get('q');
      let rows;
      if (id !== null && id !== '') {
        rows = await db.prepare('SELECT * FROM ' + table + ' WHERE ' + idKey + '=?').all(id);
      } else if (keyword) {
        const col = table === 'Words' ? 'Name' : (table === 'Idioms' ? 'Word' : 'Name');
        rows = await db.prepare('SELECT * FROM ' + table + ' WHERE ' + col + ' LIKE ? LIMIT 200').all('%' + keyword + '%');
      } else {
        const limit = Math.min(parseInt(q.get('limit'), 10) || 100, 500);
        const offset = Math.max(parseInt(q.get('offset'), 10) || 0, 0);
        rows = await db.prepare('SELECT * FROM ' + table + ' LIMIT ? OFFSET ?').all(limit, offset);
      }
      const total = await db.prepare('SELECT COUNT(*) AS n FROM ' + table + '').get();
      return sendJSON(res, 200, { ok: true, table, count: rows.length, total: total ? total.n : 0, rows });
    }

    // 其余路径 → 托管前端
    return serveStatic(res, p);
  } catch (e) {
    if (!res.headersSent) return sendJSON(res, 500, { ok: false, error: e && e.message ? e.message : String(e) });
  }
});

(async () => {
  await initSchema();
  await shSeedIfEmpty();
  server.listen(PORT, HOST, () => {
    console.log('──────────────────────────────────────────');
    console.log('  认字大冒险 · 在线后端已启动');
    console.log('  访问: http://localhost:' + PORT);
    console.log('  数据库: ' + DB_PATH + '  [' + backend + ']');
    console.log('──────────────────────────────────────────');
  });
})();
