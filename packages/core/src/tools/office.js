// Word, Excel and PowerPoint tools: create, read and edit real Office files on this computer.
// The file formats live in ../office; nothing here needs Office, Python or the network.
import { basename } from 'node:path';
import { checkPackage } from '../office/check.js';
import { CHART_TYPES, createWorkbook } from '../office/excel.js';
import { describeExcel, editExcel } from '../office/excel-edit.js';
import { MAX_OFFICE_BYTES, OFFICE_KINDS, openSource, resolvePath, saveOffice, shownPath, targetFor } from '../office/files.js';
import { OfficePackage } from '../office/package.js';
import { createDeck, LAYOUTS } from '../office/powerpoint.js';
import { describePowerPoint, editPowerPoint } from '../office/powerpoint-edit.js';
import { Deck } from '../office/slide-read.js';
import { detectLanguage, PALETTE_NAMES } from '../office/theme.js';
import { createDocument } from '../office/word.js';
import { describeWord, editWord } from '../office/word-edit.js';
import { toolFailure } from './registry.js';

/** Reading leaves files alone; everything else saves one. */
export const officeIsWrite = action => action !== 'read';

const size = bytes => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

function officeTool(kind, { name, description, properties, create, describe, edit, count }) {
  return {
    name, description,
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['create', 'read', 'edit'], description: 'create 新建；read 查看已有文件的内容和编号；edit 按编号修改' },
        path: { type: 'string', description: `.${kind} 文件路径。create 时是新文件名，用简短、说明内容的名字` },
        ...properties,
        save_as: { type: 'string', description: 'edit 的另存路径。省略时：Covey 刚生成的文件直接更新，用户自己的文件另存为“（修改版）”，原文件不变' },
      },
      required: ['action', 'path'],
    },
    async execute(args, ctx, options) {
      const resolveImage = path => resolvePath(path, ctx);
      try {
        if (args.action === 'read') return describe(new OfficePackage(openSource(args.path, kind, ctx).data), args);
        let buffer;
        let result;
        let source = null;
        if (args.action === 'create') {
          targetFor(args.path, kind, ctx); // A bad name is reported before any work is done.
          result = create(args, { resolveImage });
          buffer = result.buffer;
        } else {
          if (!Array.isArray(args.edits) || !args.edits.length) throw new Error('edit 需要 edits');
          source = openSource(args.path, kind, ctx);
          const pkg = new OfficePackage(source.data);
          if (pkg.names().some(part => part.startsWith('_xmlsignatures/'))) throw new Error('这个文件带有数字签名，修改会让签名失效。请先在 Office 里移除签名');
          result = edit(pkg, args.edits, { resolveImage });
          buffer = pkg.toBuffer();
        }
        if (ctx.signal?.aborted) return toolFailure(options, 'aborted', '已中止，没有保存文件。');
        if (buffer.length > MAX_OFFICE_BYTES) throw new Error('生成的文件超过 80 MB，请减少或压缩图片');
        const broken = checkPackage(buffer, kind);
        const inherited = source && broken.length ? new Set(checkPackage(source.data, kind)) : new Set();
        const faults = broken.filter(problem => !inherited.has(problem));
        if (faults.length) throw new Error(`自动检查没有通过，文件没有保存：${faults.slice(0, 3).join('；')}`);
        const sample = args.content ?? JSON.stringify(args.slides ?? args.sheets ?? '');
        const target = targetFor(args.action === 'create' ? args.path : args.save_as, kind, { ...ctx, officeLanguage: sample.length > 4 ? detectLanguage(sample) : 'zh-CN' }, source);
        const updated = source !== null && target === source.path;
        const saved = saveOffice(target, buffer, ctx, source);
        const shown = shownPath(saved, ctx);
        const amount = count(new OfficePackage(buffer), result);
        const lines = [args.action === 'create' ? `已生成 ${shown}（${OFFICE_KINDS[kind]}，${amount.text}，${size(buffer.length)}）` : `${updated ? '已更新' : '已另存为'} ${shown}${updated ? '' : '，原文件没有改动'}。修改：${result.done.join('；')}`];
        if (args.action === 'create' && basename(saved) !== basename(args.path)) lines.push(`同名文件已存在，没有覆盖，改用了新名字 ${basename(saved)}`);
        lines.push('自动检查：文件结构正常。');
        if (result.warnings.length) lines.push(`需要处理：\n${[...new Set(result.warnings)].slice(0, 12).map(text => `- ${text}`).join('\n')}\n先用 edit 修好再答复用户；做不到的，在答复里说明。`);
        lines.push('对话里会显示文件卡片，用户可以预览和打开，答复里不用再贴文件内容或路径。');
        return { text: lines.join('\n'), meta: { office_file: { path: saved, name: basename(saved), kind, bytes: buffer.length, count: amount.count, state: args.action === 'create' ? 'created' : updated ? 'updated' : 'copied' } } };
      } catch (error) {
        return toolFailure(options, error.kind ?? 'office', `${args.action === 'read' ? '读取' : args.action === 'edit' ? '修改' : '生成'}失败: ${error.message}`);
      }
    },
  };
}

const theme = { type: 'string', enum: PALETTE_NAMES, description: '配色，按主题选：ink 蓝灰（默认）、forest 绿、ember 砖红、plum 紫、graphite 中性灰' };
const language = { type: 'string', enum: ['zh-CN', 'zh-TW', 'en-US'], description: '文档语言，默认按内容判断' };
const from = { type: 'integer', minimum: 1, description: 'read 的起始编号，默认 1' };
const chartNote = `{type: ${CHART_TYPES.join('|')}, title, categories:[…], series:[{name, values:[…]}], format}`;

export const wordTool = officeTool('docx', {
  name: 'Word',
  description: 'Word 文档（docx）：生成、读取和修改可编辑的报告、合同、方案、简历、公文等。正文用 Markdown 书写，会变成真正的标题样式、列表、表格和图片。用户要 Word 文档时用它，不要用 Bash 或 Python 生成。',
  properties: {
    content: { type: 'string', description: `正文 Markdown：# 到 #### 标题、列表、表格、**粗体**、链接、> 引用、代码块、![说明](工作目录图片路径){width=60%}、单独一行 \\pagebreak 分页、\`\`\`chart 代码块写图表 JSON：${chartNote.replace('format}', 'format, caption}')}。文档标题写在 title，不要在正文重复` },
    title: { type: 'string' }, subtitle: { type: 'string', description: '如部门和日期' },
    style: { type: 'string', enum: ['report', 'formal'], description: 'report 现代报告（默认）；formal 正式文书：标题居中、段首缩进两字、两端对齐' },
    cover: { type: 'boolean', description: '单独的封面页，长报告使用' }, cover_note: { type: 'string', description: '封面上的补充信息，可多行' },
    toc: { type: 'boolean', description: '目录，有多个章节时使用' },
    header: { type: 'string', description: '页眉文字' }, footer: { type: 'string', description: '页脚文字' }, page_numbers: { type: 'boolean', description: '默认 true' },
    orientation: { type: 'string', enum: ['portrait', 'landscape'] }, theme, language, from,
    edits: { type: 'array', maxItems: 100, items: { type: 'object', properties: { op: { type: 'string', enum: ['replace_text', 'replace_block', 'insert', 'delete_block', 'set_cell', 'add_row'] } }, required: ['op'] }, description: '编号都以修改前 read 的结果为准：replace_text{find,replace}；replace_block{block,to?,content}；insert{after,content}（0 为开头）；delete_block{block,to?}；set_cell{block,row,column,text}；add_row{block,after?,values}。content 是 Markdown' },
  },
  create: (args, tools) => createDocument(args, tools),
  describe: (pkg, args) => describeWord(pkg, { from: args.from }),
  edit: editWord,
  count: (_, result) => (result.pages ? { text: `约 ${result.pages} 页` } : { text: '' }),
});

export const excelTool = officeTool('xlsx', {
  name: 'Excel',
  description: 'Excel 表格（xlsx）：生成、读取和修改带公式、数字格式和图表的工作簿、预算、报表、清单。能算的一律写公式，不要写算好的数。用户要 Excel 表格时用它，不要用 Bash 或 Python 生成。',
  properties: {
    sheets: {
      type: 'array', maxItems: 60, description: '工作表。数据表用 columns 和 rows：表头在第 1 行，数据从第 2 行开始，合计行紧跟数据之后。测算表用 cells 自由排版', items: {
        type: 'object', properties: {
          name: { type: 'string' },
          columns: { type: 'array', items: { type: ['string', 'object'] }, description: '列名，或 {header, format, formula, total, width}。format：integer、number、currency（¥）、usd、eur、percent（0.12 即 12%）、date、datetime、month、text 或 Excel 格式代码。formula 如 "=B{row}*C{row}"，自动填满整列。total：sum、average、min、max、count，或文字（如"合计"）' },
          rows: { type: 'array', items: { type: 'array' }, description: '二维数组。日期写 2026-12-25；公式以 = 开头；公式列填 null' },
          cells: { type: 'array', items: { type: 'object' }, description: '{cell:"B3", value, format, style}。style：title、subtitle、header、label、input（可改的假设）、total、note' },
          merges: { type: 'array', items: { type: 'string' } },
          charts: { type: 'array', items: { type: 'object' }, description: `{type: ${CHART_TYPES.join('|')}, title, x:"列名", y:["列名", {column:"列名", line:true}], position?}。line:true 把该列画成次坐标轴折线（仅 column）。没有列名时用 categories:"A2:A13" 和 series:[{name, values:"B2:B13"}]` },
        }, required: ['name'],
      },
    },
    title: { type: 'string', description: '文件属性里的标题' }, theme, language,
    sheet: { type: 'string', description: 'read 只看这个工作表' }, range: { type: 'string', description: 'read 只看这个区域，如 A1:F60' },
    edits: { type: 'array', maxItems: 300, items: { type: 'object', properties: { op: { type: 'string', enum: ['set', 'set_range', 'append_rows', 'insert_rows', 'delete_rows', 'add_sheet', 'rename_sheet', 'add_chart', 'replace_text'] } }, required: ['op'] }, description: '依次执行：set{sheet,cell,value,format?}；set_range{sheet,cell,values}；append_rows{sheet,rows}（自动加在合计行之前，公式列填 null 会自动延续）；insert_rows{sheet,after,rows}；delete_rows{sheet,row,count?}；add_sheet{content:工作表}；rename_sheet{sheet,name}；add_chart{sheet,chart}；replace_text{find,replace,sheet?}。插入和删除行会同步调整公式和图表' },
  },
  create: args => createWorkbook(args),
  describe: (pkg, args) => describeExcel(pkg, args),
  edit: editExcel,
  count: pkg => { const count = pkg.names().filter(name => /^xl\/worksheets\/[^/]+\.xml$/.test(name)).length; return { count, text: `${count} 个工作表` }; },
});

export const powerPointTool = officeTool('pptx', {
  name: 'PowerPoint',
  description: 'PPT 演示文稿（pptx、幻灯片）：生成、读取和修改可编辑的演示文稿，文字、表格和图表都能在 PowerPoint 或 WPS 里继续编辑。用户要 PPT 时用它，不要用 Bash 或 Python 生成。',
  properties: {
    slides: {
      type: 'array', maxItems: 80, items: { type: 'object', properties: { layout: { type: 'string', enum: LAYOUTS } }, required: ['layout'] },
      description: `每页一个对象，都有 layout 和 title，可加 notes（演讲备注）。一页只讲一件事，标题直接写结论，版式要有变化，少用整页要点：
title、closing、section{subtitle}；agenda{items:[文字或{title,text}]} 2–8 项；bullets{bullets:[文字或{text,sub:[…]}], image?}；two_columns{left:{heading,bullets}, right:{…}}；cards{items:[{title,text}]} 2–6 张；stats{items:[{value,label,note}], text?} 1–4 个大数字；steps{items:[{title,text,time?}]} 2–6 步，也用于时间线；chart{chart:${chartNote}, bullets?}；table{table:{columns,rows}, text?} 行数多会自动续页；image{image, caption?}；quote{text, by}`,
    },
    title: { type: 'string', description: '文件属性里的标题' }, theme, language, from,
    edits: { type: 'array', maxItems: 100, items: { type: 'object', properties: { op: { type: 'string', enum: ['replace_text', 'set_text', 'set_cell', 'set_chart', 'set_notes', 'insert_slides', 'replace_slide', 'delete_slide', 'move_slide'] } }, required: ['op'] }, description: '页码和 # 编号都以修改前 read 的结果为准：replace_text{find,replace,slide?}；set_text{slide,shape,text}（多段用数组）；set_cell{slide,shape,row,column,text}；set_chart{slide,shape,chart}；set_notes{slide,text}；insert_slides{after,slides}（0 为开头）；replace_slide{slide,slides:[…]}；delete_slide{slide}；move_slide{slide,to}。新页沿用原文件的版式和配色' },
  },
  create: (args, tools) => createDeck(args, tools),
  describe: (pkg, args) => describePowerPoint(pkg, { from: args.from }),
  edit: editPowerPoint,
  count: pkg => { const count = new Deck(pkg).slides.length; return { count, text: `${count} 页` }; },
});

export const officeTools = [wordTool, excelTool, powerPointTool];
