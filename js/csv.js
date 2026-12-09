/* ============ CSV 工具：导出 / 解析 ============ */

function csvEscape(v) {
  const s = String(v ?? '');
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/* 生成 CSV 文本（带 BOM，Excel 打开不乱码） */
function toCSV(headers, rows) {
  const lines = [headers.map(csvEscape).join(',')];
  rows.forEach(r => lines.push(r.map(csvEscape).join(',')));
  return '\uFEFF' + lines.join('\r\n');
}

function downloadCSV(filename, content) {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/* 读取文件文本：自动识别 UTF-8 / UTF-16 / GBK(Excel默认ANSI) 编码 */
function readFileText(file, cb, onErr) {
  const reader = new FileReader();
  reader.onload = e => {
    const buf = e.target.result;
    const bytes = new Uint8Array(buf);
    let text = '';
    try {
      if (bytes[0] === 0xFF && bytes[1] === 0xFE) {
        text = new TextDecoder('utf-16le').decode(buf.slice(2));
      } else if (bytes[0] === 0xFE && bytes[1] === 0xFF) {
        text = new TextDecoder('utf-16be').decode(buf.slice(2));
      } else {
        try {
          text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
        } catch (err) {
          /* 非 UTF-8（多为 Excel 另存的 ANSI/GBK），按 GBK 解码 */
          text = new TextDecoder('gbk').decode(buf);
        }
      }
    } catch (err) {
      text = new TextDecoder('utf-8').decode(buf);
    }
    cb(text);
  };
  reader.onerror = () => { if (typeof onErr === 'function') onErr(); else if (typeof toast === 'function') toast('文件读取失败'); };
  reader.readAsArrayBuffer(file);
}

/* 解析 CSV 文本 → 二维数组（支持引号包裹、换行、双引号转义、BOM） */
function parseCSV(text) {
  text = String(text || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [], field = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQ = false;
      } else field += ch;
    } else {
      if (ch === '"') inQ = true;
      else if (ch === ',') { row.push(field); field = ''; }
      else if (ch === '\n') { row.push(field); field = ''; rows.push(row); row = []; }
      else if (ch !== '\r') field += ch;
    }
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(c => String(c).trim() !== ''));
}

/* 二维数组 → 对象数组（首行作表头） */
function csvToObjects(rows) {
  if (!rows.length) return [];
  const headers = rows[0].map(h => String(h).trim());
  return rows.slice(1).map(r => {
    const o = {};
    headers.forEach((h, i) => { o[h] = (r[i] ?? '').trim(); });
    return o;
  });
}

/* 日期归一：2026/1/5、2026.1.5、20260105 → 2026-01-05 */
function normDate(v) {
  v = String(v || '').trim();
  if (!v) return '';
  const m = v.match(/^(\d{4})[-/.年]?(\d{1,2})[-/.月]?(\d{1,2})/);
  if (!m) return '';
  const p = n => String(n).padStart(2, '0');
  return `${m[1]}-${p(m[2])}-${p(m[3])}`;
}
