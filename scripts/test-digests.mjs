#!/usr/bin/env node
// 文件重點檢查的測試：餵各種正確與錯誤的摘要檔，確認檢查有擋下該擋的。
//
//   node scripts/test-digests.mjs
//
// 測試資料是虛構的「9999 範例公司」，只存在暫存資料夾，不會進網站。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDigest, renderDigest, brokerStats, numbersIn } from './lib/digest.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'site.config.json'), 'utf8'));

// 暫存的 sources/：一份逐字稿（txt）和一份券商報告（pdf，只用來測「PDF 需人工核對」）
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'digest-test-'));
fs.mkdirSync(path.join(tmp, 'sources', '9999'), { recursive: true });
fs.writeFileSync(
  path.join(tmp, 'sources', '9999', '2026-10-20_法說會.txt'),
  [
    '財務長：第三季營收為 1,250 億元，季增 8.5%，毛利率 41.2%。',
    '總經理：我們預估第四季營收將介於 1,300 億到 1,350 億元之間。',
    '今年資本支出維持 300 億元，主要用在新產線。',
    '問：AI 客戶的需求有沒有放緩？答：目前看不到放緩，訂單能見度到明年上半年。',
  ].join('\n')
);
fs.writeFileSync(path.join(tmp, 'sources', '9999', '2026-10-25_甲證券.pdf'), '%PDF-1.4 測試用假檔');

const baseCall = () => ({
  date: '2026-10-20',
  period: '2026Q3',
  title: '2026 年第三季法人說明會',
  source: 'AlphaMemo',
  file: '9999/2026-10-20_法說會.txt',
  points: [
    { topic: '財務數字', text: '第三季營收 1,250 億元，季增 8.5%', quote: '第三季營收為 1,250 億元，季增 8.5%', at: 'p.1' },
    { topic: '營運展望', text: '公司預估第四季營收 1,300 億到 1,350 億元', quote: '預估第四季營收將介於 1,300 億到 1,350 億元', at: 'p.1' },
    { topic: '資本支出與產能', text: '今年資本支出維持 300 億元，用於新產線', quote: '今年資本支出維持 300 億元', at: 'p.2' },
  ],
});
const baseBroker = () => ({
  broker: '甲證券',
  date: '2026-10-25',
  rating: '買進',
  target_price: 520,
  eps: [{ year: '2026', value: 18.2 }],
  file: '9999/2026-10-25_甲證券.pdf',
  checked: '2026-12-08',
  points: [
    { kind: '論點', text: 'AI 客戶訂單帶動新產線滿載', quote: 'AI客戶訂單帶動新產線滿載', at: 'p.2' },
    { kind: '風險', text: '新產線折舊會壓低明年毛利率', quote: '新產線折舊將壓抑毛利率', at: 'p.4' },
  ],
});
const base = () => ({ code: '9999', updated: '2026-12-08', calls: [baseCall()], brokers: [baseBroker()] });

// 英文逐字稿：金額用 billion、數字常拼成英文單字、毛利率變動用 basis points
fs.writeFileSync(
  path.join(tmp, 'sources', '9999', '2026-10-21_法說會.txt'),
  [
    '(00:01:53) In US dollar terms, revenue increased 16.2 percent sequentially to 46.7 billion, above the high end of our guidance.',
    '(00:02:47) Two nanometer process technology contributed eight percent of wafer revenue.',
    '(00:06:37) Our gross margin decreased by 130 basis points sequentially to 66.4 percent.',
  ].join('\n')
);
const englishCall = (firstText = '以美元計，第三季營收季增 16.2%，達 467 億美元') => ({
  date: '2026-10-21',
  period: '2026Q3',
  title: '英文法說會',
  source: 'AlphaMemo 逐字稿',
  file: '9999/2026-10-21_法說會.txt',
  points: [
    { topic: '財務數字', text: firstText, quote: 'revenue increased 16.2 percent sequentially to 46.7 billion', at: '00:01:53' },
    { topic: '產品與客戶', text: '2 奈米占晶圓營收 8%', quote: 'Two nanometer process technology contributed eight percent of wafer revenue', at: '00:02:47' },
    { topic: '毛利率與費用', text: '毛利率季減 1.3 個百分點，降到 66.4%', quote: 'decreased by 130 basis points sequentially to 66.4 percent', at: '00:06:37' },
  ],
});

const run = (digest, root = tmp) =>
  checkDigest(digest, { file: 'test.json', code: '9999', root, config, bannedWords: config.bannedWords }).errors;

// 每個案例：改哪裡 → 應該出現的錯誤關鍵字（null 代表應該通過）
const cases = [
  ['正確的摘要檔', (d) => d, null],
  ['只有法說會、沒有券商報告也可以', (d) => ({ ...d, brokers: [] }), null],
  ['數字是 AI 自己改的（8.5% 寫成 9%）', (d) => ((d.calls[0].points[0].text = '第三季營收 1,250 億元，季增 9%'), d), '不在原文摘句裡'],
  ['數字是 AI 自己算的（區間寫成中間值）', (d) => ((d.calls[0].points[1].text = '公司預估第四季營收約 1,325 億元'), d), '1325'],
  ['原文摘句在逐字稿裡找不到', (d) => ((d.calls[0].points[2].quote = '今年資本支出提高到 350 億元'), d), '原檔裡找不到'],
  ['全形數字與千分位寫法不同也算同一句', (d) => ((d.calls[0].points[0].quote = '第三季營收為１２５０億元，季增８.５%'), d), null],
  ['PDF 券商報告沒有人工核對日期', (d) => (delete d.brokers[0].checked, d), '請人工核對'],
  ['核對日期早於報告日期', (d) => ((d.brokers[0].checked = '2026-10-01'), d), '不能早於報告日期'],
  ['法說會重點用了沒定義的主題', (d) => ((d.calls[0].points[0].topic = '雜談'), d), 'topic 必須是'],
  ['沒有標原文位置', (d) => ((d.calls[0].points[0].at = '第一頁'), d), '原文位置'],
  ['原文摘句太長（整段照抄）', (d) => ((d.calls[0].points[0].quote = '第三季營收為 1,250 億元，季增 8.5%，毛利率 41.2%。'.repeat(4)), d), '只摘能證明'],
  ['英文逐字稿：billion 換算成億、拼成英文的數字', (d) => (d.calls.push(englishCall()), d), null],
  ['英文逐字稿：把 46.7 billion 寫成 46.7 億（AlphaMemo Memo 真的出現過的錯誤）', (d) => (d.calls.push(englishCall('以美元計，第三季營收季增 16.2%，達 46.7 億美元')), d), '單位寫錯'],
  ['英文逐字稿：換算算錯（46.7 billion 寫成 476 億）', (d) => (d.calls.push(englishCall('以美元計，第三季營收季增 16.2%，達 476 億美元')), d), '476'],
  ['法說會重點太少', (d) => (d.calls[0].points.splice(1), d), '要有 3 到 10 個重點'],
  ['本站自己的文字出現禁用詞', (d) => ((d.calls[0].points[2].text = '今年資本支出維持 300 億元，可以買進'), d), '禁用詞「買進」'],
  ['券商評等寫「買進」是允許的引用', (d) => d, null],
  ['目標價寫成文字', (d) => ((d.brokers[0].target_price = '520 元'), d), 'target_price 要寫數字'],
  ['報告沒寫目標價就填 null', (d) => ((d.brokers[0].target_price = null), d), null],
  ['券商的法說會備忘錄沒有評等：rating 填 null', (d) => ((d.brokers[0].rating = null), (d.brokers[0].title = 'Call Memo'), d), null],
  ['原文位置用編號式文件的「第8點」', (d) => ((d.brokers[0].points[0].at = '第8點'), d), null],
  ['評等寫成空字串', (d) => ((d.brokers[0].rating = ''), d), '沒寫評等就填 null'],
  ['原檔放錯股票的資料夾', (d) => ((d.calls[0].file = '2330/2026-10-20_法說會.txt'), d), '這是 9999 的摘要'],
  ['摘要檔代號和筆記不一致', (d) => ((d.code = '2330'), d), '代號（9999）不一致'],
  ['本機沒有原檔時不比對、但其他規則照樣檢查', (d) => d, null, path.join(tmp, 'no-sources')],
  ['AI 輸出的格式壞掉（文件不是物件）', (d) => ((d.calls = ['第三季營收 1,250 億元']), d), '必須是一個物件'],
];

let passed = 0;
const failures = [];
for (const [name, mutate, expect, root] of cases) {
  const errs = run(mutate(base()), root);
  const ok = expect === null ? errs.length === 0 : errs.some((e) => e.includes(expect));
  if (ok) passed++;
  else failures.push(`✗ ${name}\n    預期：${expect ?? '通過'}\n    實際：${errs.join(' / ') || '通過'}`);
  console.log(`${ok ? '✓' : '✗'} ${name}${expect ? `（擋下：${expect}）` : ''}`);
}

// 程式算的數字：目標價區間與中位數
const st = brokerStats([{ target_price: 520 }, { target_price: 480 }, { target_price: null }, { target_price: 600 }]);
const statsOk = st.min === 480 && st.max === 600 && st.median === 520 && st.priced === 3 && st.count === 4;
console.log(`${statsOk ? '✓' : '✗'} 目標價區間與中位數由程式計算（480–600，中位數 520）`);
if (statsOk) passed++;
else failures.push(`✗ 目標價統計：${JSON.stringify(st)}`);

// 年份與季別不算「需要出處的數字」
const yearsOk = numbersIn('2026Q3 第3季 營收 1,250 億元').join() === '1250';
console.log(`${yearsOk ? '✓' : '✗'} 年份與季別不列入數字核對`);
if (yearsOk) passed++;
else failures.push('✗ 年份與季別判斷');

// 只有一份報告寫目標價時，直接寫目標價，不顯示「520–520」這種區間
const oneHtml = renderDigest({ ...base(), brokers: [baseBroker(), { ...baseBroker(), broker: '乙投顧', target_price: null }] });
const oneOk = oneHtml.includes('（1 份有寫目標價），目標價 <span class="num">520</span> 元。') && !oneHtml.includes('520–520');
console.log(`${oneOk ? '✓' : '✗'} 只有一份目標價時不顯示區間與中位數`);
if (oneOk) passed++;
else failures.push('✗ 單一目標價的顯示');

// 產生的 HTML 有標示券商看法、不輸出原文摘句
const html = renderDigest(base());
const htmlOk = html.includes('不是本站的意見') && html.includes('520 元') && !html.includes('AI客戶訂單帶動新產線滿載');
console.log(`${htmlOk ? '✓' : '✗'} 網頁標示券商看法，且不公開原文摘句`);
if (htmlOk) passed++;
else failures.push('✗ HTML 輸出');

fs.rmSync(tmp, { recursive: true, force: true });
const total = cases.length + 4;
console.log(`\n${passed}/${total} 通過`);
if (failures.length) {
  console.error(`\n${failures.join('\n')}`);
  process.exit(1);
}
