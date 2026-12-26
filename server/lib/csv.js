/* CSV 解析 / 生成（无第三方依赖，支持引号、换行、BOM） */
function stripBOM(s) { return s.charCodeAt(0) === 0xFEFF ? s.slice(1) : s; }

function parseCSV(input, opt) {
  opt = opt || {};
  const text = stripBOM(String(input));
  const rows = [];
  let row = [], cur = '', q = false, i = 0;
  while (i < text.length) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') { cur += '"'; i += 2; continue; }
        q = false; i++; continue;
      }
      cur += c; i++; continue;
    }
    if (c === '"') { q = true; i++; continue; }
    if (c === ',') { row.push(cur); cur = ''; i++; continue; }
    if (c === '\r') { i++; continue; }
    if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; i++; continue; }
    cur += c; i++;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  const clean = rows.filter(r => !(r.length === 1 && r[0].trim() === ''));
  if (!clean.length) return [];
  if (opt.columns) {
    const head = clean[0].map(h => String(h || '').trim());
    return clean.slice(1).map(r => {
      const o = {};
      head.forEach((h, i) => o[h] = r[i] === undefined ? '' : String(r[i]).trim());
      return o;
    });
  }
  return clean;
}

function stringifyCSV(rows2d) {
  return (rows2d || []).map(r => r.map(v => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }).join(',')).join('\r\n');
}

module.exports = { parseCSV, stringifyCSV, stripBOM };
