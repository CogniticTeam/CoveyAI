import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const home = mkdtempSync(join(tmpdir(), 'covey-office-'));
process.env.TORA_HOME = join(home, 'data');
const cwd = join(home, 'work');
mkdirSync(cwd);
after(() => rmSync(home, { recursive: true, force: true }));

const { wordTool, excelTool, powerPointTool } = await import('../src/tools/office.js');
const { checkPackage } = await import('../src/office/check.js');
const { OfficePackage } = await import('../src/office/package.js');
const { previewOffice } = await import('../src/office/preview.js');
const { shiftFormula, translateFormula, createEvaluator } = await import('../src/office/formula.js');
const { formatValue, dateSerial } = await import('../src/office/numfmt.js');
const { replaceInParagraphs } = await import('../src/office/word-edit.js');
const { parseXml, serialize } = await import('../src/office/xml.js');
const { decidePermission, matchRule } = await import('../src/agent.js');
const { extractAttachment, renderAttachments } = await import('../src/attachments.js');
const samples = await import('./fixtures/office-samples.mjs');

const ctx = { cwd, sandboxRoots: undefined };
const run = async (tool, args, context = ctx) => { const value = await tool.execute(args, context, { structuredErrors: true }); return typeof value === 'string' ? { ok: true, text: value } : { ok: value.ok !== false, ...value }; };
const read = name => readFileSync(join(cwd, name));

test('the three samples are created, sound and readable', async () => {
  for (const [tool, args, kind] of [[wordTool, samples.report(), 'docx'], [excelTool, samples.workbook, 'xlsx'], [powerPointTool, samples.deck(), 'pptx']]) {
    const result = await run(tool, args);
    assert.ok(result.ok, result.text);
    assert.doesNotMatch(result.text, /需要处理/, result.text);
    assert.equal(result.meta.office_file.kind, kind);
    assert.deepEqual(checkPackage(read(args.path), kind), []);
    assert.equal(previewOffice(new OfficePackage(read(args.path)), kind).kind, kind);
    const { text } = await extractAttachment({ path: join(cwd, args.path) });
    assert.match(text, /华东|产品发布/);
  }
});

test('formulas are calculated, moved and checked', async () => {
  assert.equal(shiftFormula('SUM(B2:B10)+Other!B3+$A$11', { sheet: 'S', own: 'S', at: 10, count: 2 }), 'SUM(B2:B12)+Other!B3+$A$13');
  assert.equal(shiftFormula('SUM(B2:B10)', { sheet: 'S', own: 'S', at: 3, count: -2 }), 'SUM(B2:B8)');
  assert.equal(shiftFormula('B4', { sheet: 'S', own: 'S', at: 3, count: -1 }), '#REF!');
  assert.equal(translateFormula('B2*$C$1+A$1', 3, 1), 'C5*$C$1+B$1');
  const cells = { '0,0': 10, '1,0': 20, '2,0': null };
  const value = formula => createEvaluator({ sheets: ['S'], size: () => ({ rows: 3, columns: 1 }), cell: (_, r, c) => (r === 9 ? { formula } : { value: cells[`${r},${c}`] ?? null }) })('S', 9, 9);
  for (const [formula, expected] of [['=SUM(A1:A3)', 30], ['=AVERAGE(A:A)', 15], ['=-2^2', 4], ['=ROUND(2.675,2)', 2.68], ['=IF(A1>5,"大","小")&"!"', '大!'], ['=IFERROR(A1/0,"无")', '无'], ['=VLOOKUP(20,A1:A3,1,FALSE)', 20], ['=COUNTIF(A1:A3,">=15")', 1], ['=TEXT(0.256,"0.0%")', '25.6%']]) assert.equal(value(formula), expected, formula);
  assert.deepEqual(value('=A1/A3'), { error: '#DIV/0!' });
  assert.equal(formatValue(1234567.891, '¥#,##0.00'), '¥1,234,567.89');
  assert.equal(formatValue(dateSerial('2026-12-25'), 'yyyy"年"m"月"d"日"'), '2026年12月25日');
  const broken = await run(excelTool, { action: 'create', path: '错.xlsx', sheets: [{ name: 'A', cells: [{ cell: 'A1', value: '=SUM(A1:A3)' }] }] });
  assert.equal(broken.ok, false);
  assert.match(broken.text, /循环引用/);
  assert.ok(!existsSync(join(cwd, '错.xlsx')));
});

test('rows go in before the total and everything follows', async () => {
  await run(excelTool, { ...samples.workbook, path: '改.xlsx' });
  const result = await run(excelTool, { action: 'edit', path: '改.xlsx', edits: [{ op: 'append_rows', sheet: '月度销售', rows: [['13月', 1500000, 800000]] }, { op: 'delete_rows', sheet: '月度销售', row: 3 }, { op: 'rename_sheet', sheet: '月度销售', name: '销售 明细' }, { op: 'add_sheet', content: { name: '汇总', columns: ['项目', { header: '值', format: 'currency' }], rows: [['全年', "='销售 明细'!B14"]] } }] });
  assert.ok(result.ok, result.text);
  assert.equal(result.meta.office_file.state, 'updated');
  const text = (await run(excelTool, { action: 'read', path: '改.xlsx' })).text;
  assert.match(text, /A13=13月 \| B13=¥1,500,000\.00 \| C13=¥800,000\.00 \| D13=¥700,000\.00 \{=B13-C13\}/);
  assert.match(text, /A14=合计 \| B14=¥13,590,000\.00 \{=SUM\(B2:B13\)\}/);
  assert.match(text, /B4=¥13,590,000\.00 \{='销售 明细'!B14\}/);
  assert.match(text, /A2=全年 \| B2=¥13,590,000\.00/);
  assert.match(new OfficePackage(read('改.xlsx')).text('xl/charts/chart1.xml'), /'销售 明细'!\$B\$2:\$B\$13/);
});

test('a person\'s own file is never written over', async () => {
  await run(wordTool, { action: 'create', path: '合同.docx', title: '合同', content: '甲方：某公司\n\n乙方同意在三十日内完成全部交付工作。' });
  const pkg = new OfficePackage(read('合同.docx'));
  pkg.set('docProps/app.xml', pkg.text('docProps/app.xml').replace('Covey', 'Microsoft Office Word'), 'application/vnd.openxmlformats-officedocument.extended-properties+xml');
  writeFileSync(join(cwd, '合同.docx'), pkg.toBuffer()); // saved again in Word
  const before = read('合同.docx');
  const edited = await run(wordTool, { action: 'edit', path: '合同.docx', edits: [{ op: 'replace_text', find: '三十日', replace: '六十日' }] });
  assert.equal(edited.meta.office_file.name, '合同（修改版）.docx');
  assert.deepEqual(read('合同.docx'), before);
  assert.match((await run(wordTool, { action: 'read', path: '合同（修改版）.docx' })).text, /六十日/);
  const again = await run(wordTool, { action: 'edit', path: '合同（修改版）.docx', edits: [{ op: 'replace_text', find: '六十日', replace: '九十日' }] });
  assert.equal(again.meta.office_file.state, 'updated');
  const created = await run(wordTool, { action: 'create', path: '合同.docx', content: '新的' });
  assert.equal(created.meta.office_file.name, '合同 (2).docx');
  const asked = await run(wordTool, { action: 'edit', path: '合同（修改版）.docx', save_as: '合同.docx', edits: [{ op: 'replace_text', find: '九十日', replace: '十日' }] });
  assert.equal(asked.meta.office_file.name, '合同 (3).docx');
  assert.deepEqual(read('合同.docx'), before);
});

test('paths stay inside the workspace, except files the person attached', async () => {
  const outside = join(home, '外面.docx');
  await run(wordTool, { action: 'create', path: '里面.docx', content: '附件正文内容' });
  writeFileSync(outside, read('里面.docx'));
  assert.match((await run(wordTool, { action: 'read', path: outside })).text, /路径越界/);
  assert.equal((await run(wordTool, { action: 'create', path: '../逃.docx', content: 'x' })).ok, false);
  const attached = { ...ctx, attachedFiles: () => [{ name: '外面.docx', path: outside }] };
  assert.match((await run(wordTool, { action: 'read', path: '外面.docx' }, attached)).text, /附件正文内容/);
  const copy = await run(wordTool, { action: 'edit', path: '外面.docx', edits: [{ op: 'insert', after: 1, content: '补充' }] }, attached);
  assert.ok(copy.meta.office_file.path.endsWith('/work/外面（修改版）.docx') || copy.meta.office_file.path.endsWith('\\work\\外面（修改版）.docx'));
  assert.match(renderAttachments([await extractAttachment({ path: outside })]), /path 直接填文件名/);
});

test('slides are edited by their original numbers', async () => {
  await run(powerPointTool, { ...samples.deck(), path: '改.pptx' });
  const result = await run(powerPointTool, { action: 'edit', path: '改.pptx', edits: [{ op: 'delete_slide', slide: 3 }, { op: 'insert_slides', after: 4, slides: [{ layout: 'cards', title: '新增页', items: ['甲', '乙'] }] }, { op: 'replace_slide', slide: 5, slides: [{ layout: 'bullets', title: '重做', bullets: ['一'] }] }, { op: 'move_slide', slide: 11, to: 2 }, { op: 'set_text', slide: 7, shape: 4, text: '很长'.repeat(60) }] });
  assert.ok(result.ok, result.text);
  assert.match(result.text, /文字约超出文本框/);
  const text = (await run(powerPointTool, { action: 'read', path: '改.pptx' })).text;
  const titles = [...text.matchAll(/ 标题：(.*)/g)].map(match => match[1]);
  assert.deepEqual(titles.slice(0, 7), ['2027 年产品发布计划', '让人放心的产品，才会被每天打开。', '今天讨论四件事', '企业用户连续三年快速增长', '新增页', '重做', '三个版本，各解决一个问题']);
});

test('text split over several runs is replaced and keeps its look', () => {
  const root = parseXml('<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>合同金</w:t></w:r><w:r><w:t>额为 100 元</w:t></w:r></w:p>');
  assert.equal(replaceInParagraphs({ name: 'x', attrs: [], children: [root] }, '合同金额为 100', '总价为 $& 200'), 1);
  assert.equal(serialize(root), '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">总价为 $&amp; 200</w:t></w:r><w:r><w:t xml:space="preserve"> 元</w:t></w:r></w:p>');
  assert.throws(() => parseXml('<!DOCTYPE x [<!ENTITY a "b">]><x/>'), /DOCTYPE/);
});

test('problems come back in words the model can act on', async () => {
  const crowded = await run(powerPointTool, { action: 'create', path: '挤.pptx', slides: [{ layout: 'bullets', title: '太多', bullets: Array.from({ length: 30 }, () => '这一条要点写得非常长，会占掉整整一行还要多一点的位置，根本放不下') }] });
  assert.match(crowded.text, /第 1 页：要点放不下/);
  const table = await run(powerPointTool, { action: 'create', path: '长表.pptx', slides: [{ layout: 'table', title: '名单', table: { columns: ['名字', '分数'], rows: Array.from({ length: 40 }, (_, i) => [`人${i}`, String(i)]) } }] });
  assert.ok(table.meta.office_file.count > 1);
  assert.match((await run(powerPointTool, { action: 'read', path: '长表.pptx' })).text, /名单（续）/);
  assert.match((await run(wordTool, { action: 'create', path: 'a.doc', content: 'x' })).text, /\.docx/);
  assert.match((await run(wordTool, { action: 'create', path: 'b.docx', content: '![x](https://example.com/a.png)' })).text, /网络地址/);
});

test('saving follows the same permission rules as Write', () => {
  const edit = { action: 'edit', path: 'a/b.docx', edits: [] };
  assert.equal(decidePermission('default', 'Word', { action: 'read', path: 'a.docx' }).behavior, 'allow');
  assert.equal(decidePermission('default', 'Word', edit).behavior, 'ask');
  assert.deepEqual(decidePermission('default', 'Word', edit).suggestedRules.map(rule => rule.rule_content), ['a/**']);
  assert.equal(decidePermission('accept_edits', 'Excel', { action: 'create', path: 'a.xlsx' }).behavior, 'allow');
  assert.equal(decidePermission('explore', 'PowerPoint', { action: 'create', path: 'a.pptx' }).behavior, 'deny');
  const allow = { tool_name: 'Word', rule_content: 'a/**', behavior: 'allow' };
  assert.equal(matchRule(allow, 'Word', edit), true);
  assert.equal(matchRule(allow, 'Word', { ...edit, save_as: 'c/d.docx' }), false);
  assert.equal(matchRule({ ...allow, behavior: 'deny', rule_content: 'c/**' }, 'Word', { ...edit, save_as: 'c/d.docx' }), true);
});
