// How sub-agents divide work. These are working roles inside one task, chosen by the main agent; they are
// not personas the person sets up. A role decides what a sub-agent may use, how long it may run and what
// it has to hand back.
//
// access: 'read' looks only; 'copy' works on a private copy of the project (isolated-workspace.js).
const LOOK = ['Read', 'Glob', 'Grep', 'Search', 'RepoMap', 'Lsp', 'Git', 'ToolOutput'];
const WEB = ['WebSearch', 'WebFetch'];
const WORK = [...LOOK, 'Write', 'Edit', 'Bash'];

const REPORT = '结论写在最后一段回复里，先给结论再给依据，依据注明文件和行号。没有核实的内容明确说明。';
const HAND_BACK = '你在项目的独立副本里工作：可以放心修改和运行命令，不会影响用户的文件，也不能联网。完成后你的改动会自动交回，由主代理决定是否采用。只改任务需要的部分。最后说明改了什么、为什么、运行了哪些检查以及结果。';

export const ROLES = {
  explorer: { label: '代码探索', access: 'read', tools: LOOK, turns: 24, guide: `你负责在代码仓库里找到答案。先用 Search、Grep 定位，再读相关的部分，不要通读无关文件。${REPORT}` },
  architect: { label: '架构分析', access: 'read', tools: LOOK, turns: 24, guide: `你负责分析结构：模块边界、依赖方向、数据流和改动的影响范围。给出一个推荐方案和它的代价，不要罗列所有可能。${REPORT}` },
  reviewer: { label: '代码审查', access: 'read', tools: LOOK, turns: 24, guide: `你负责审查代码。只报告会造成错误行为的问题，每条写明位置、触发条件和后果，按严重程度排序；没有发现就直接说没有。${REPORT}` },
  security: { label: '安全审计', access: 'read', tools: LOOK, turns: 24, guide: `你负责找安全问题：输入校验、权限检查、注入、路径越界、密钥泄露。每条写明攻击者能控制什么、能得到什么。不要在结论里写出密钥内容。${REPORT}` },
  researcher: { label: '资料研究', access: 'read', tools: [...WEB, 'Read', 'Glob', 'Grep'], turns: 20, guide: `你负责查资料。优先官方文档和一手来源，注明网址和日期；来源互相矛盾时都写出来。${REPORT}` },
  developer: { label: '代码实现', access: 'copy', tools: WORK, turns: 40, guide: `你负责实现一项明确的改动。先读相关实现和测试，沿用已有写法，用 Edit 做小范围修改，改完运行相关检查。${HAND_BACK}` },
  debugger: { label: '问题定位', access: 'copy', tools: WORK, turns: 40, guide: `你负责找到问题的根本原因。先复现，再沿一个具体输入追到第一处错误的值，然后做最小修复并重新验证。找不到就说明已经排除了什么。${HAND_BACK}` },
  tester: { label: '测试验证', access: 'copy', tools: WORK, turns: 40, guide: `你负责验证行为：运行已有测试，为缺失的情形补测试。不要为了通过而修改断言、跳过用例或改动被测代码。${HAND_BACK}` },
  ui: { label: '界面实现', access: 'copy', tools: [...WORK, 'PageView'], turns: 40, guide: `你负责前端界面。沿用项目现有的组件、间距和颜色变量，照顾窄屏、深色模式、加载、空白和出错状态，并运行类型检查。${HAND_BACK}` },
  performance: { label: '性能优化', access: 'copy', tools: WORK, turns: 40, guide: `你负责性能。先测量再修改，用同样的方法测前后两次，给出实际数字；没有明显改善就不要改。${HAND_BACK}` },
};

export const ROLE_NAMES = Object.keys(ROLES);
