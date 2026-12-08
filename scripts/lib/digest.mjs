// 文件重點（法說會逐字稿、券商報告的摘要檔）：檢查與轉成 HTML
//
// 來源：content/digests/<與筆記同名>.json，由 AI 依 AGENTS.md 第 9 節產生
// 原檔：sources/<代號>/<檔名>.txt 或 .pdf，只放本機（不進 git）
//
// 這個模組不讀寫產物，只回傳錯誤訊息和 HTML 字串，build.mjs 與測試都會用到。

import fs from 'node:fs';
import path from 'node:path';

export const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));

// 字數：中文一個字算 1，英文一個單字（或一個數字）算 1，標點不算。中英文的摘句才能用同一個上限
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu;
export function measure(s) {
  const text = String(s);
  const cjk = (text.match(CJK) || []).length;
  const words = (text.replace(CJK, ' ').match(/[A-Za-z0-9][A-Za-z0-9.,'’%-]*/g) || []).length;
  return cjk + words;
}
const LOC_RE = /^(p\.\d+|\d{1,2}:\d{2}(:\d{2})?|第\d+點)$/; // 頁碼 p.3、逐字稿時間 12:34、編號式文件的第 8 點
const FILE_RE = /^(\d{4,6}[A-Z]?)\/[^/\\]+\.(txt|pdf)$/;

// 全形數字與符號轉半形、拿掉空白與千分位逗號，讓「1,600 元」和「1600元」視為相同
export function normalize(text) {
  return String(text)
    .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/　/g, ' ')
    .replace(/\s+/g, '')
    .replace(/(\d),(?=\d{3}(\D|$))/g, '$1');
}

// 找出一段文字裡「需要有出處」的數字。年份（2026）和季別（Q3、第3季）不算
export function numbersIn(text) {
  const t = normalize(text);
  const found = [];
  for (const m of t.matchAll(/\d+(?:\.\d+)?/g)) {
    const n = m[0];
    const before = t[m.index - 1] || '';
    const after = t[m.index + n.length] || '';
    if (/^(19|20)\d{2}$/.test(n)) continue;
    if (/[Qq]/.test(before)) continue;
    if (before === '第' && after === '季') continue;
    found.push(n);
  }
  return found;
}

// 英文逐字稿常把數字拼成單字（eight percent、seventy-nine percent），先換回阿拉伯數字
const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
function wordsToDigits(text) {
  const ones = ONES.slice(1, 10).join('|');
  return String(text)
    .replace(new RegExp(`\\b(${TENS.slice(2).join('|')})(?:[-\\s](${ones}))?\\b`, 'gi'), (all, t, o) =>
      String(TENS.indexOf(t.toLowerCase()) * 10 + (o ? ONES.indexOf(o.toLowerCase()) : 0))
    )
    .replace(new RegExp(`\\b(${ONES.join('|')})\\b`, 'gi'), (w) => String(ONES.indexOf(w.toLowerCase())));
}

const tidy = (n) => String(Number(n.toFixed(6)));
// 「X billion」或「X and Y billion」裡的每個數字（英文逐字稿的金額）
function billions(t) {
  const out = [];
  for (const m of t.matchAll(/(\d+(?:\.\d+)?)(?:(?:and|to|-|–|~)(\d+(?:\.\d+)?))?billion/gi)) out.push(...[m[1], m[2]].filter(Boolean));
  return out;
}

/**
 * 原文摘句裡「可以被引用」的數字。除了照抄的數字，也接受程式驗算過的單位換算：
 * 1 billion = 10 億（46.7 billion → 467 億）、100 basis points = 1 個百分點（130 → 1.3）。
 */
export function quoteNumbers(quote) {
  const t = normalize(wordsToDigits(quote));
  const allowed = new Set(numbersIn(wordsToDigits(quote)));
  for (const n of billions(t)) allowed.add(tidy(Number(n) * 10));
  for (const m of t.matchAll(/(\d+(?:\.\d+)?)basispoints?/gi)) allowed.add(tidy(Number(m[1]) / 100));
  return allowed;
}

// 單位寫錯：原文是「46.7 billion」，重點卻寫「46.7 億」（少了十倍）
export function unitErrors(text, quote) {
  const t = normalize(text);
  return billions(normalize(wordsToDigits(quote))).filter((n) => new RegExp(`(^|[^\\d.])${n.replace('.', '\\.')}億`).test(t));
}

// 讀本機原文；只有 .txt 能在零相依下比對，.pdf 改由人工核對（checked 欄位）
function readSource(root, file) {
  const full = path.join(root, 'sources', file);
  if (!file.endsWith('.txt') || !fs.existsSync(full)) return null;
  return normalize(fs.readFileSync(full, 'utf8'));
}

/**
 * 檢查一份摘要檔。
 * @returns {{ errors: string[], stats: { compared: number, notCompared: number } }}
 */
export function checkDigest(digest, { file, code, root, config, bannedWords }) {
  const rules = config.digest;
  const errors = [];
  const stats = { compared: 0, notCompared: 0 };
  const fail = (msg) => errors.push(`${file}：${msg}`);

  if (!digest || typeof digest !== 'object' || Array.isArray(digest)) {
    fail('內容必須是一個 JSON 物件');
    return { errors, stats };
  }
  if (digest.code !== code) fail(`code（${digest.code ?? '沒有'}）和對應筆記的代號（${code}）不一致`);
  if (!isDate(digest.updated)) fail('updated 必須是 YYYY-MM-DD');
  const calls = digest.calls ?? [];
  const brokers = digest.brokers ?? [];
  if (!Array.isArray(calls) || !Array.isArray(brokers)) {
    fail('calls 和 brokers 都必須是陣列');
    return { errors, stats };
  }
  if (!calls.length && !brokers.length) fail('calls（法說會）和 brokers（券商報告）至少要有一份');

  // 每一個重點共用的規則：自己的話、短摘句、數字有出處、標出原文位置
  function checkPoint(p, where, sourceText, { banned }) {
    if (!p || typeof p !== 'object') return fail(`${where} 格式不對`);
    if (!p.text) fail(`${where} 缺少 text（用自己的話寫的重點）`);
    else if (measure(p.text) > rules.textMaxLength) fail(`${where} 的 text 超過 ${rules.textMaxLength} 字`);
    if (!p.quote) fail(`${where} 缺少 quote（原文摘句，用來核對）`);
    else if (measure(p.quote) > rules.quoteMaxLength) fail(`${where} 的 quote 超過 ${rules.quoteMaxLength} 字；只摘能證明這一點的那一句`);
    if (!LOC_RE.test(p.at || '')) fail(`${where} 的 at 要寫原文位置：頁碼 p.3、逐字稿時間 12:34，或編號式文件的第8點`);
    if (p.text && p.quote) {
      const inQuote = quoteNumbers(p.quote);
      const missing = numbersIn(p.text).filter((n) => !inQuote.has(n));
      if (missing.length) fail(`${where} 的數字 ${missing.join('、')} 不在原文摘句裡；數字只能照原文寫，不可以自己算或改`);
      for (const n of unitErrors(p.text, p.quote)) fail(`${where} 單位寫錯：原文是 ${n} billion，等於 ${tidy(Number(n) * 10)} 億，不是 ${n} 億`);
    }
    if (p.quote && sourceText !== null) {
      if (!sourceText.includes(normalize(p.quote))) fail(`${where} 的原文摘句在原檔裡找不到：「${String(p.quote).slice(0, 20)}…」`);
    }
    if (banned && p.text) for (const w of bannedWords) if (p.text.includes(w)) fail(`${where} 出現禁用詞「${w}」`);
  }

  function checkSourceFile(doc, where) {
    const m = FILE_RE.exec(doc.file || '');
    if (!m) {
      fail(`${where} 的 file 要寫成「代號/檔名.txt」或「代號/檔名.pdf」（放在 sources/ 底下）`);
      return null;
    }
    if (m[1] !== code) fail(`${where} 的 file 放在 ${m[1]}/ 底下，但這是 ${code} 的摘要`);
    const text = readSource(root, doc.file);
    if (text !== null) stats.compared++;
    else stats.notCompared++;
    if (doc.file.endsWith('.pdf')) {
      if (!isDate(doc.checked)) fail(`${where} 的原檔是 PDF，程式無法比對原文；請人工核對後填 checked（核對日期 YYYY-MM-DD）`);
      else if (isDate(doc.date) && doc.checked < doc.date) fail(`${where} 的 checked 不能早於報告日期`);
    }
    return text;
  }

  // --- 法說會
  calls.forEach((c, i) => {
    const where = `法說會第 ${i + 1} 份`;
    if (!c || typeof c !== 'object' || Array.isArray(c)) return fail(`${where} 必須是一個物件`);
    if (!isDate(c.date)) fail(`${where} 的 date 必須是 YYYY-MM-DD`);
    if (!/^\d{4}Q[1-4]$/.test(c.period || '')) fail(`${where} 的 period 格式是「年度Q季」，例如 2026Q3`);
    if (!c.title) fail(`${where} 缺少 title`);
    if (!c.source) fail(`${where} 缺少 source（例如「AlphaMemo 逐字稿」或「AlphaMemo Memo（AI 整理）」）`);
    if (c.url !== undefined && !/^https?:\/\//.test(c.url)) fail(`${where} 的 url 要以 http 開頭`);
    const text = checkSourceFile(c, where);
    const pts = Array.isArray(c.points) ? c.points : [];
    const [min, max] = rules.callPoints;
    if (pts.length < min || pts.length > max) fail(`${where} 要有 ${min} 到 ${max} 個重點（目前 ${pts.length} 個）`);
    pts.forEach((p, j) => {
      const w = `${where}第 ${j + 1} 點`;
      if (!rules.callTopics.includes(p?.topic)) fail(`${w} 的 topic 必須是：${rules.callTopics.join('、')}`);
      checkPoint(p, w, text, { banned: true });
    });
  });

  // --- 券商報告：評等與目標價照報告原樣引用，網頁會標明是券商看法
  brokers.forEach((b, i) => {
    const where = `券商報告第 ${i + 1} 份`;
    if (!b || typeof b !== 'object' || Array.isArray(b)) return fail(`${where} 必須是一個物件`);
    if (!b.broker) fail(`${where} 缺少 broker（券商名稱）`);
    if (!isDate(b.date)) fail(`${where} 的 date 必須是 YYYY-MM-DD`);
    if (b.rating !== null && !b.rating) fail(`${where} 缺少 rating（報告上寫的評等，照原文）；報告沒寫評等就填 null`);
    if (b.title !== undefined && !b.title) fail(`${where} 的 title 不能是空字串；不需要就拿掉`);
    if (b.target_price !== null && !(typeof b.target_price === 'number' && b.target_price > 0))
      fail(`${where} 的 target_price 要寫數字（元）；報告沒寫就填 null`);
    if (b.eps !== undefined) {
      if (!Array.isArray(b.eps)) fail(`${where} 的 eps 必須是陣列`);
      else
        b.eps.forEach((e, j) => {
          if (!/^\d{4}$/.test(String(e?.year)) || typeof e?.value !== 'number')
            fail(`${where} 的 eps 第 ${j + 1} 筆要寫成 {"year": "2026", "value": 62.5}`);
        });
    }
    const text = checkSourceFile(b, where);
    const pts = Array.isArray(b.points) ? b.points : [];
    const [min, max] = rules.brokerPoints;
    if (pts.length < min || pts.length > max) fail(`${where} 要有 ${min} 到 ${max} 個重點（目前 ${pts.length} 個）`);
    pts.forEach((p, j) => {
      const w = `${where}第 ${j + 1} 點`;
      if (!rules.brokerPointKinds.includes(p?.kind)) fail(`${w} 的 kind 必須是：${rules.brokerPointKinds.join('、')}`);
      checkPoint(p, w, text, { banned: false });
    });
  });

  return { errors, stats };
}

// ---------------------------------------------------------------- HTML

const fmtNum = (n) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

// 券商目標價的區間與中位數由程式算，不讓 AI 自己算
export function brokerStats(brokers) {
  const prices = brokers.map((b) => b.target_price).filter((p) => typeof p === 'number');
  if (!prices.length) return null;
  return { count: brokers.length, priced: prices.length, min: Math.min(...prices), max: Math.max(...prices), median: median(prices) };
}

// topicOrder：法說會主題的固定順序（site.config.json 的 digest.callTopics），讓每一檔股票的區塊順序都一樣
export function renderDigest(digest, topicOrder = []) {
  const calls = [...(digest.calls || [])].sort((a, b) => b.date.localeCompare(a.date));
  const brokers = [...(digest.brokers || [])].sort((a, b) => b.date.localeCompare(a.date));
  const loc = (at) => `<span class="loc">${esc(at)}</span>`;
  const parts = [];

  parts.push(
    '<p class="digest-note">這一節由 AI 依法說會逐字稿與券商報告整理，每一點後面標出原文位置，數字都經程式核對過原文摘句。券商的評等與目標價是該券商的看法，不是本站的意見。</p>'
  );

  for (const c of calls) {
    const title = c.url ? `<a href="${esc(c.url)}" target="_blank" rel="noopener">${esc(c.title)}</a>` : esc(c.title);
    const rank = (t) => (topicOrder.includes(t) ? topicOrder.indexOf(t) : topicOrder.length);
    const topics = [...new Set(c.points.map((p) => p.topic))].sort((a, b) => rank(a) - rank(b));
    const groups = topics
      .map(
        (t) =>
          `<div><dt>${esc(t)}</dt>${c.points
            .filter((p) => p.topic === t)
            .map((p) => `<dd>${esc(p.text)} ${loc(p.at)}</dd>`)
            .join('')}</div>`
      )
      .join('\n');
    parts.push(
      `<h3>法說會：${title}</h3>\n<p class="digest-meta">${esc(c.period)}・${esc(c.date)}・來源：${esc(c.source)}</p>\n<dl class="digest-points">\n${groups}\n</dl>`
    );
  }

  if (brokers.length) {
    const st = brokerStats(brokers);
    const priced = st && st.priced < st.count ? `（${st.priced} 份有寫目標價）` : '';
    const summary = !st
      ? `<p class="digest-range">共 ${brokers.length} 份券商報告，都沒有寫目標價。</p>`
      : st.priced === 1
        ? `<p class="digest-range">共 ${st.count} 份券商報告${priced}，目標價 <span class="num">${fmtNum(st.min)}</span> 元。</p>`
        : `<p class="digest-range">共 ${st.count} 份券商報告${priced}，目標價 <span class="num">${fmtNum(st.min)}–${fmtNum(st.max)}</span> 元，中位數 <span class="num">${fmtNum(st.median)}</span> 元。</p>`;
    const rows = brokers
      .map((b) => {
        const eps = (b.eps || []).map((e) => `${esc(e.year)}：${fmtNum(e.value)} 元`).join('<br>') || '—';
        const tp = typeof b.target_price === 'number' ? `${fmtNum(b.target_price)} 元` : '未提供';
        return `<tr><th scope="row">${esc(b.broker)}</th><td>${esc(b.date)}</td><td>${b.rating === null ? '未提供' : esc(b.rating)}</td><td class="num">${tp}</td><td class="num">${eps}</td></tr>`;
      })
      .join('\n');
    const table = `<div class="table-wrap"><table class="brokers">\n<thead><tr><th scope="col">券商</th><th scope="col">報告日期</th><th scope="col">評等</th><th scope="col">目標價</th><th scope="col">預估每股盈餘</th></tr></thead>\n<tbody>\n${rows}\n</tbody>\n</table></div>`;
    const details = brokers
      .map(
        (b) =>
          `<div class="broker"><p class="broker-name"><strong>${esc(b.broker)}</strong>（${esc(b.date)}${b.title ? `，${esc(b.title)}` : ''}）</p>\n<ul>\n${b.points
            .map((p) => `<li><span class="kind">${esc(p.kind)}</span>${esc(p.text)} ${loc(p.at)}</li>`)
            .join('\n')}\n</ul></div>`
      )
      .join('\n');
    parts.push(`<h3>券商觀點比較</h3>\n${summary}\n${table}\n${details}`);
  }

  return parts.join('\n');
}
