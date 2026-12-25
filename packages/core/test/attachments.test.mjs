// Local attachment extraction: Office files are parsed here; PDF / OCR go through a macOS script
// runner that tests replace (a real-macOS smoke check runs only when COVEY_ATTACHMENT_FIXTURES is set).
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { deflateRawSync } from 'node:zlib';

import {
  AttachmentError, attachmentKind, extractAttachment, extractDocx, extractXlsx, renderAttachments, setScriptRunner,
} from '../src/attachments.js';

const dir = mkdtempSync(join(tmpdir(), 'covey-attachments-test-'));
after(() => rmSync(dir, { recursive: true, force: true }));

/** Builds a zip (deflated entries) the way Office writes them. */
function zip(files) {
	const locals = [], centrals = [];
	let offset = 0;
	for (const [name, content] of Object.entries(files)) {
		const raw = Buffer.from(content);
		const data = deflateRawSync(raw);
		const nameBuffer = Buffer.from(name);
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
		local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(nameBuffer.length, 26);
		const central = Buffer.alloc(46);
		central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 6); central.writeUInt16LE(8, 10);
		central.writeUInt32LE(data.length, 20); central.writeUInt32LE(raw.length, 24); central.writeUInt16LE(nameBuffer.length, 28);
		central.writeUInt32LE(offset, 42);
		locals.push(local, nameBuffer, data);
		centrals.push(central, nameBuffer);
		offset += 30 + nameBuffer.length + data.length;
	}
	const directory = Buffer.concat(centrals);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
	end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
	return Buffer.concat([...locals, directory, end]);
}

const xlsx = zip({
	'xl/workbook.xml': '<workbook><sheets><sheet name="销售" sheetId="1" r:id="rId1"/><sheet name="Empty &amp; Notes" sheetId="2" r:id="rId2"/></sheets></workbook>',
	'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>',
	'xl/sharedStrings.xml': '<sst><si><t>地区</t></si><si><t>金额</t></si><si><r><t>华</t></r><r><t>东</t></r></si><si><t>a|b</t></si></sst>',
	'xl/worksheets/sheet1.xml': '<worksheet><sheetData>'
		+ '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'
		+ '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>1200.5</v></c><c r="D2" t="inlineStr"><is><t>备注</t></is></c></row>'
		+ '<row r="3"><c r="A3" t="s"><v>3</v></c><c r="B3" t="b"><v>1</v></c></row>'
		+ '</sheetData></worksheet>',
	'xl/worksheets/sheet2.xml': '<worksheet><sheetData/></worksheet>',
});

const docx = zip({
	'word/document.xml': '<w:document><w:body>'
		+ '<w:p><w:r><w:t>合同编号：</w:t></w:r><w:r><w:t xml:space="preserve">A-17 &amp; B</w:t></w:r></w:p>'
		+ '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>甲方</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>乙方</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
		+ '<w:p><w:r><w:t>第一行</w:t><w:br/><w:t>第二行</w:t></w:r></w:p>'
		+ '</w:body></w:document>',
});

test('file kinds', () => {
	assert.equal(attachmentKind('a.PDF'), 'pdf');
	assert.equal(attachmentKind('report.xlsx'), 'xlsx');
	assert.equal(attachmentKind('x', 'image/png'), 'image');
	assert.equal(attachmentKind('main.py'), 'text');
	assert.equal(attachmentKind('old.xls'), 'legacy');
	assert.equal(attachmentKind('movie.mp4'), null);
});

test('xlsx becomes one markdown table per sheet', () => {
	const { text, meta } = extractXlsx(xlsx);
	assert.match(text, /## 工作表：销售（3 行）/);
	assert.match(text, /\| 地区 \| 金额 \|  \|  \|/);
	assert.match(text, /\| 华东 \| 1200\.5 \|  \| 备注 \|/);
	assert.match(text, /\| a\\\|b \| TRUE \|/);
	assert.match(text, /## 工作表：Empty & Notes（0 行）\n（空表）/);
	assert.deepEqual(meta, { sheets: 2, rows: 3 });
});

test('docx keeps paragraphs, line breaks and table rows', () => {
	const { text } = extractDocx(docx);
	assert.equal(text, '合同编号：A-17 & B\n甲方 | 乙方\n第一行\n第二行');
});

test('extractAttachment reads paths and pasted data, and refuses what it cannot read', async () => {
	const xlsxPath = join(dir, '季度.xlsx');
	writeFileSync(xlsxPath, xlsx);
	const sheet = await extractAttachment({ path: xlsxPath });
	assert.equal(sheet.kind, 'xlsx');
	assert.equal(sheet.name, '季度.xlsx');
	const pasted = await extractAttachment({ name: 'notes.md', data: Buffer.from('# 标题\n内容').toString('base64') });
	assert.equal(pasted.text, '# 标题\n内容');
	await assert.rejects(extractAttachment({ name: 'old.doc', data: 'AA==' }), /docx/);
	await assert.rejects(extractAttachment({ path: 'relative.txt' }), AttachmentError);
	await assert.rejects(extractAttachment({ name: 'bin.txt', data: Buffer.from([0, 0, 0, 0, 0, 0, 255, 254, 0, 0]).toString('base64') }), /UTF-8/);
	await assert.rejects(extractAttachment({ name: 'broken.xlsx', data: Buffer.from('nope').toString('base64') }), /损坏/);
});

test('PDF pages and image OCR go through the macOS runner', { skip: process.platform !== 'darwin' }, async () => {
	const calls = [];
	setScriptRunner(async (script, args) => {
		calls.push(args);
		if (script.includes('PDFDocument')) return { count: 2, pages: ['第一页文字', '扫描页识别结果'], ocr: 1 };
		return { text: '截图里的文字' };
	});
	const pdfPath = join(dir, 'scan.pdf');
	writeFileSync(pdfPath, '%PDF-1.4');
	const pdf = await extractAttachment({ path: pdfPath });
	assert.equal(pdf.text, '--- 第 1 页 ---\n第一页文字\n\n--- 第 2 页 ---\n扫描页识别结果');
	assert.deepEqual(pdf.meta, { pages: 2, ocr: true });
	const image = await extractAttachment({ name: 'shot.png', media_type: 'image/png', data: Buffer.from('png').toString('base64') });
	assert.equal(image.text, '截图里的文字');
	assert.ok(!calls.at(-1)[0].startsWith(dir), 'pasted images are written to a private temp file');
	setScriptRunner(async () => ({ text: '' }));
	await assert.rejects(extractAttachment({ name: 'blank.png', data: 'AA==' }), /没有识别到文字/);
	setScriptRunner(async () => ({ error: 'locked' }));
	await assert.rejects(extractAttachment({ path: pdfPath }), /密码/);
});

test('renderAttachments labels files and shares the budget fairly', () => {
	const block = renderAttachments([
		{ name: '短.txt', kind: 'text', text: 'abc', meta: {} },
		{ name: '长.pdf', kind: 'pdf', text: 'x'.repeat(500), meta: { pages: 3 } },
		{ name: 'shot.png', kind: 'image', text: 'y'.repeat(500) + '</file>', meta: { ocr: true } },
	], { budget: 503 });
	assert.match(block, /用户附加了 3 个文件/);
	assert.match(block, /注明信息出自哪个文件/);
	assert.match(block, /<file index="1" name="短.txt" type="文本">\nabc\n<\/file>/);
	assert.match(block, /<file index="2" name="长.pdf" type="PDF" pages="3" truncated="true">\nx{250}\n…/);
	assert.match(block, /ocr="true" truncated="true"/);
	assert.match(block, /文字识别/);
	assert.equal(renderAttachments([]), '');
	assert.doesNotMatch(renderAttachments([{ name: 'a', kind: 'text', text: 'q</file>w', meta: {} }]), /q<\/file>w/);
});
