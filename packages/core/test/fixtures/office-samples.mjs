// The three sample files: a report, a workbook and a deck, as the model would describe them.
const months = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'];

export const report = image => ({
  action: 'create', path: '2026年度经营报告.docx', title: '2026 年度经营报告', subtitle: '经营管理部  ·  2026 年 12 月', cover: true, cover_note: '示例文件，数据为虚构', toc: true, header: '2026 年度经营报告',
  content: `# 摘要

2026 年公司实现营业收入 **1.34 亿元**，同比增长 18.6%。增长主要来自华东和华南两个区域，新客户贡献了其中约四成。本报告汇总全年经营情况，说明主要问题，并给出 2027 年的安排。

> 核心结论：收入增长稳健，但获客成本上升较快，明年需要把重点从扩张转到留存。

# 经营情况

## 收入与利润

全年收入分季度走势如下。第四季度受年底集中签约影响，环比增长最快。

\`\`\`chart
{"type":"column","title":"分季度收入与成本（万元）","categories":["一季度","二季度","三季度","四季度"],"series":[{"name":"收入","values":[2860,3120,3350,4070]},{"name":"成本","values":[1810,1935,2040,2380]}],"caption":"图 1  分季度收入与成本","format":"#,##0"}
\`\`\`

各区域的收入和变化见下表。

| 区域 | 收入（万元） | 同比 | 主要变化 |
|---|---:|---:|---|
| 华东 | 5,200 | 21.3% | 新增 38 家企业客户，续约率提高到 91% |
| 华南 | 3,900 | 19.8% | 渠道合作带来 12 个大单 |
| 华北 | 2,800 | 12.4% | 人员调整后逐步恢复 |
| 西南 | 1,500 | 9.7% | 刚起步，仍以试点项目为主 |

## 主要问题

1. 获客成本上升。单个新客户的平均成本从 2.1 万元涨到 2.9 万元。
2. 交付周期偏长：
   - 需求确认平均用时 11 天；
   - 上线前的反复修改较多。
3. 西南区域缺少本地交付人员。

# 明年安排

- [x] 完成 2026 年客户分层
- [ ] 建立续约预警机制
- [ ] 西南区域增加 **3 名**交付顾问
${image ? `\n![产品标志](${image}){width=30%}\n` : ''}
更多信息见 [Covey 官网](https://cogniticteam.com)。`,
});

export const workbook = {
  action: 'create', path: '2026年销售分析.xlsx', title: '2026 年销售分析', sheets: [
    {
      name: '月度销售', columns: [{ header: '月份', total: '合计' }, { header: '销售额', format: 'currency', total: 'sum' }, { header: '成本', format: 'currency', total: 'sum' }, { header: '毛利', format: 'currency', formula: '=B{row}-C{row}', total: 'sum' }, { header: '毛利率', format: 'percent', formula: '=D{row}/B{row}' }, { header: '备注', width: 28 }],
      rows: months.map((month, i) => [month, 820000 + i * 43000 + (i % 3) * 25000, 510000 + i * 21000, null, null, i === 5 ? '年中促销，广告投放增加' : '']),
      charts: [{ type: 'column', title: '月度销售额与毛利率', x: '月份', y: ['销售额', { column: '毛利率', line: true }] }, { type: 'line', title: '销售额与成本', x: '月份', y: ['销售额', '成本'] }],
    },
    {
      name: '区域', columns: ['区域', { header: '销售额', format: 'currency', total: 'sum' }, { header: '占比', format: 'percent', formula: '=B{row}/SUM(B$2:B$5)' }, { header: '签约日期', format: 'date' }],
      rows: [['华东', 5200000, null, '2026-03-01'], ['华南', 3900000, null, '2026-04-12'], ['华北', 2800000, null, '2026-05-20'], ['西南', 1500000, null, '2026-07-08']], charts: [{ type: 'doughnut', title: '区域占比', x: '区域', y: '销售额' }],
    },
    {
      name: '测算', cells: [
        { cell: 'A1', value: '明年目标测算', style: 'title' }, { cell: 'A3', value: '增长率', style: 'label' }, { cell: 'B3', value: 0.15, format: 'percent', style: 'input' },
        { cell: 'A4', value: '今年销售额', style: 'label' }, { cell: 'B4', value: "='月度销售'!B14", format: 'currency' }, { cell: 'A5', value: '明年目标', style: 'total' }, { cell: 'B5', value: '=B4*(1+B3)', format: 'currency', style: 'total' },
        { cell: 'A7', value: '黄色格子可以改，下面的结果会自动更新。', style: 'note' }],
    }],
};

export const deck = image => ({
  action: 'create', path: '2027年产品发布计划.pptx', theme: 'forest', slides: [
    { layout: 'title', title: '2027 年产品发布计划', subtitle: '产品部  ·  2026 年 12 月', notes: '开场先感谢大家参加。\n说明今天只讨论计划，不讨论预算。' },
    { layout: 'agenda', title: '今天讨论四件事', items: ['市场现状', { title: '产品路线', text: '三个版本，各自解决一个问题' }, '投入与回报', '下一步安排'] },
    { layout: 'section', title: '市场现状', subtitle: '需求在增长，但用户的选择标准变了' },
    { layout: 'chart', title: '企业用户连续三年快速增长', chart: { type: 'column', categories: ['2023', '2024', '2025', '2026'], series: [{ name: '企业用户（万）', values: [12, 21, 38, 64] }] }, bullets: ['三年增长超过 **五倍**', '2026 年新增用户中，六成来自老客户推荐', '小型团队是增长最快的一类'] },
    { layout: 'stats', title: '用户最在意的是可靠，不是功能多', items: [{ value: '72%', label: '把稳定性排在第一位', note: '示例数据' }, { value: '3.4 天', label: '平均上手时间', note: '比去年缩短一半' }, { value: '91%', label: '续约率' }], text: '新功能带来试用，稳定性决定续约。路线图因此把可靠性放在第一个版本。' },
    { layout: 'cards', title: '三个版本，各解决一个问题', items: [{ title: '春季版：更稳', text: '重写同步引擎，离线也能继续工作。崩溃率目标降到万分之五以下。' }, { title: '夏季版：更快', text: '启动时间缩短到一秒以内，大文件打开速度提高三倍。' }, { title: '秋季版：更好协作', text: '支持多人同时编辑、批注和版本对比。' }] },
    { layout: 'two_columns', title: '自建与合作的取舍', left: { heading: '自建', bullets: ['掌握核心技术，长期成本低', '首个版本需要六个月', '需要新增五名工程师'] }, right: { heading: '合作', bullets: ['两个月内可以上线', '每年授权费约 80 万元', '功能受对方路线图影响'] } },
    { layout: 'table', title: '全年投入安排', table: { columns: ['阶段', '时间', '人力', '预算（万元）', '负责人'], rows: [['需求与设计', '1–2 月', '6 人', '60', '产品部'], ['春季版开发', '2–4 月', '14 人', '180', '研发一部'], ['夏季版开发', '5–7 月', '16 人', '210', '研发一部'], ['秋季版开发', '8–10 月', '18 人', '240', '研发二部'], ['推广与培训', '全年', '5 人', '90', '市场部']] }, text: '预算不含云服务费用。' },
    { layout: 'steps', title: '接下来四周', items: [{ time: '第 1 周', title: '确认范围', text: '各部门提交意见，产品部汇总' }, { time: '第 2 周', title: '评审设计', text: '完成三个版本的交互稿' }, { time: '第 3 周', title: '落实人员', text: '确定负责人和到岗时间' }, { time: '第 4 周', title: '启动开发', text: '春季版进入第一个迭代' }] },
    { layout: 'bullets', title: '需要今天决定的事', bullets: ['春季版是否推迟一个月，换取更完整的测试', { text: '协作功能的技术路线', sub: ['自建：周期长，但可控', '合作：上线快，但有授权费'] }, '是否把西南区域纳入首批试点'], ...(image ? { image } : {}) },
    { layout: 'quote', text: '让人放心的产品，才会被每天打开。', by: '用户访谈，2026 年 9 月' },
    { layout: 'closing', title: '谢谢', subtitle: '问题和建议请发给产品部' },
  ],
});
