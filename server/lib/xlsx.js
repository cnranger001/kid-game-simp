/* 极简 XLSX 读写（无第三方依赖）：字符串用 inlineStr，表头加粗 + 深色底 + 冻结首行 */
const { writeZip, readZip } = require('./zip');

const xe = s => String(s === null || s === undefined ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/\u0000/g, '');
const xd = s => String(s)
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&#x([0-9a-fA-F]+);/g, (m, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(+d))
  .replace(/&amp;/g, '&');

function colLetter(i) {          // 0 -> A
  let s = '';
  i = i + 1;
  while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); }
  return s;
}

const CT = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
{SHEETS_CT}</Types>`;

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1F3A5F"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="1" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf></cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

function sheetXML(data, widths) {
  const nr = data.length, nc = Math.max(1, ...data.map(r => r.length));
  let x = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<dimension ref="A1:${colLetter(nc - 1)}${nr}"/>
<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="15"/>`;
  if (widths && widths.length) {
    x += '<cols>' + widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('') + '</cols>';
  }
  x += '<sheetData>';
  data.forEach((row, ri) => {
    x += `<row r="${ri + 1}">`;
    row.forEach((v, ci) => {
      const ref = colLetter(ci) + (ri + 1);
      if (v === null || v === undefined || v === '') { x += `<c r="${ref}"/>`; return; }
      if (typeof v === 'number' && Number.isFinite(v)) { x += `<c r="${ref}"${ri ? '' : ' s="1"'}><v>${v}</v></c>`; return; }
      x += `<c r="${ref}"${ri ? '' : ' s="1"'} t="inlineStr"><is><t xml:space="preserve">${xe(v)}</t></is></c>`;
    });
    x += '</row>';
  });
  return x + '</sheetData></worksheet>';
}

/* sheets: [{name, data:[[...]], widths:[...]}]，data[0] 为表头 */
function writeXlsx(sheets) {
  const files = [];
  const sheetsCT = sheets.map((s, i) =>
    `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('');
  files.push({ name: '[Content_Types].xml', data: CT.replace('{SHEETS_CT}', sheetsCT) });
  files.push({ name: '_rels/.rels', data: ROOT_RELS });
  files.push({
    name: 'xl/workbook.xml',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>${sheets.map((s, i) => `<sheet name="${xe(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`
  });
  files.push({
    name: 'xl/_rels/workbook.xml.rels',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${sheets.map((s, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('\n')}
<Relationship Id="rIdS" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`
  });
  files.push({ name: 'xl/styles.xml', data: STYLES });
  sheets.forEach((s, i) => files.push({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXML(s.data, s.widths) }));
  return writeZip(files);
}

function colIndex(ref) {
  const m = /^([A-Z]+)/.exec(ref || '');
  if (!m) return 0;
  let n = 0;
  for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/* 读取第一个工作表 → [{表头: 值}] */
function readXlsx(buf) {
  const files = readZip(buf);
  let shared = [];
  if (files['xl/sharedStrings.xml']) {
    const s = files['xl/sharedStrings.xml'].toString('utf8');
    shared = [...s.matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m =>
      [...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(t => xd(t[1])).join(''));
  }
  const key = Object.keys(files).find(k => /^xl\/worksheets\/sheet\d*\.xml$/.test(k));
  if (!key) throw new Error('xlsx 里没有工作表');
  const xml = files[key].toString('utf8');
  const rows = [...xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)].map(m => m[1]);
  if (!rows.length) return [];
  const grid = rows.map(r => {
    const cells = [];
    for (const m of r.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attr = m[1] || '', inner = m[2] || '';
      const ci = colIndex((/r="([A-Z]+\d+)"/.exec(attr) || [])[1]);
      const t = (/t="([^"]+)"/.exec(attr) || [])[1] || '';
      const vm = /<v>([\s\S]*?)<\/v>/.exec(inner);
      const im = /<is>([\s\S]*?)<\/is>/.exec(inner);
      let v = '';
      if (t === 's') v = shared[+(vm ? vm[1] : -1)] || '';
      else if (t === 'inlineStr') v = im ? [...im[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(x => xd(x[1])).join('') : '';
      else if (vm) v = xd(vm[1]);
      cells[ci] = v;
    }
    return cells;
  });
  const head = grid[0].map((h, i) => String(h || '').trim() || ('列' + (i + 1)));
  return grid.slice(1).map(r => {
    const o = {};
    head.forEach((h, i) => o[h] = r[i] === undefined ? '' : r[i]);
    return o;
  });
}

module.exports = { writeXlsx, readXlsx };
