import i18n from '@/i18n';

const HAN = /\p{Script=Han}/u;

/**
 * Sentences the core's own tools put around their results, as (pattern of a whole line, key, names of its groups).
 * The core words them in Simplified Chinese because the model reads them; the person sees them in the interface language.
 */
const LINES: [RegExp, string, string[]?][] = [
	[/^无匹配: (.*)$/, 'noMatch', ['text']],
	[/^…?\s*\[输出过长，已截断 (\d+) 字符\]…?$/, 'cut', ['number']],
	[/^…\[已(?:省略|截断) (\d+) 字符.*\]…$/, 'cut', ['number']],
	[/^… \[共 (\d+) 字符；.*\] …$/, 'cutTotal', ['number']],
	[/^\[输出超过捕获上限，仅保留开头和结尾\]$/, 'cutMiddle'],
	[/^命令已被用户中止。$/, 'commandStopped'],
	[/^命令超时（(\d+)ms）已终止。.*$/, 'commandTimeout', ['number']],
	[/^(?:命令执行结果未知。.*|\[shell 在运行期间断开.*\])$/, 'commandUnknown'],
	[/^\[(?:持久 shell 已退出|shell 未就绪|命令超时 \d+ms).*\]$/, 'shellRestarted'],
	[/^命令在 .*已转到后台继续运行，编号 (cmd_\w+)。.*$/, 'commandMoved', ['id']],
	[/^已在后台运行，编号 (cmd_\w+)。.*$/, 'commandInBackground', ['id']],
	[/^后台命令 (cmd_\w+) 已停止。$/, 'commandEnded', ['id']],
	[/^\[没有新的输出\]$/, 'noNewOutput'],
	[/^\[更早的 (\d+) 行输出已不再保留\]$/, 'olderLines', ['number']],
	[/^没有后台命令。$/, 'noCommands'],
	[/^\[(?:沙箱默认没有网络|沙箱里没有网络|这条命令只开放了本机网络).*\]$/, 'sandboxOffline'],
	[/^用户没有允许这条命令使用网络。.*$/, 'networkDenied'],
	[/^(.+)（共 (\d+) 行）.*$/, 'fileLines', ['path', 'number']],
	[/^\[终端现在位于 (.+?)，不在项目目录里。.*\]$/, 'shellFolder', ['path']],
	[/^\[终端(?:已进入|现在位于) (.+?)；.*\]$/, 'shellFolder', ['path']],
	[/^\[沙箱只允许写入.*\]$/, 'sandbox'],
	[/^工具不可用：未选择工作目录。.*$/, 'noFolder'],
	[/^已中止(?:：用户停止了本次回复|工具搜索)?。?$/, 'stopped'],
	[/^这是一个目录，共 (\d+) 项.*：$/, 'folder', ['number']],
	[/^已创建 (.+)（\d+ 字符，(\d+) 行）$/, 'created', ['path', 'number']],
	[/^已(?:写入|修改) (.+)（.*\+(\d+)\/-(\d+) 行.*）$/, 'changed', ['path', 'added', 'removed']],
	[/^…共 (\d+) 个匹配，仅显示前 (\d+)$/, 'firstOf', ['total', 'number']],
	[/^…结果已达 (\d+) 条上限$/, 'limit', ['number']],
	[/^（没有搜索生成目录 (.+?)(?: 等 \d+ 个)?；.*）$/, 'skippedFolders', ['path']],
	[/^检查点时间线：$/, 'checkpoints'],
	[/^已创建检查点 id=(\d+)（.*）。$/, 'checkpointMade', ['number']],
	[/^已回滚到 id=(\d+)：.*$/, 'checkpointRestored', ['number']],
	[/^已存入(?:全局|项目)记忆：$/, 'memorySaved'],
	[/^(?:已更新(?:全局|项目)记忆|内容与已有记忆相似，已合并更新.*)：$/, 'memoryUpdated'],
	[/^已删除记忆 .*。$/, 'memoryDeleted'],
	[/^(?:找到 \d+ 条相关记忆|共 \d+ 条(?:（显示前.*）)?)：$/, 'memories'],
	[/^(?:没有与「.*」相关的记忆|这个范围还没有任何记忆)。$/, 'noMemories'],
	[/^已创建 #(T\d+)：(.*)（共 \d+ 条任务）。$/, 'taskMade', ['id', 'text']],
	[/^已更新 #(T\d+)：(.*)$/, 'taskUpdated', ['id', 'text']],
	[/^共 (\d+) 条（完成 (\d+)）：$/, 'tasks', ['total', 'number']],
	[/^当前没有任务。.*$/, 'noTasks'],
	[/^搜索「(.*)」共 (\d+) 条.*：$/, 'searchFound', ['text', 'number']],
	[/^搜索「(.*)」未找到结果。.*$/, 'noMatch', ['text']],
	[/^(?:已生成 (.+)（.*）|(?:已更新|已另存为) (.+?)(?:，原文件没有改动)?。修改：.*)$/, 'fileSaved', ['path']],
	[/^自动检查：文件结构正常。$/, 'fileChecked'],
	[/^同名文件已存在.*新名字 (.+)$/, 'fileRenamed', ['path']],
	[/^需要处理：$/, 'fileWarnings'],
	[/^(.+) · (?:手机|桌面) (\d+) 宽，页面全高 (\d+)$/, 'pageSize', ['title', 'width', 'height']],
	[/^报错 (\d+) 条：$/, 'pageErrors', ['number']],
	[/^没有报错。$/, 'noPageErrors'],
	[/^内容宽 (\d+)，.*$/, 'pageTooWide', ['number']],
	[/^脚本结果：(.*)$/, 'scriptResult', ['text']],
	[/^(?:已打开|已新建标签页 #\d+|已切换到标签页 #\d+)「(.*)」$/, 'opened', ['text']],
	[/^(?:页面已打开|已(?:新建|切换到)标签页 #\d+|已(?:点击|按下|关闭标签页|尝试在).*|已在 .+ 输入 .*|\w+ 完成。)$/, 'done'],
	[/^共 (\d+) 个标签页.*：$/, 'tabs', ['number']],
	[/^「(.*)」的结果：$/, 'agentResult', ['text']],
	[/^（子代理：(\d+) 次工具调用.*）$/, 'agentSteps', ['number']],
	[/^子代理「(.*)」(?:未完成|没有产出).*$/, 'agentStopped', ['text']],
	[/^(?:已在后台开始|已排队，有空位就开始)：子代理「(.*?)」，编号 agent_.*$/, 'agentStarted', ['text']],
	[/^已转告「(.*?)」，.*$/, 'agentTold', ['text']],
	[/^(?:已停止|用户停止了子代理)「(.*?)」，它没有交回结果.*$/, 'agentStopped', ['text']],
	[/^还没有结果：$/, 'agentsWorking'],
	[/^- agent_\w+「(.*?)」（.*）$/, 'agentLine', ['text']],
	[/^没有改动任何文件。$/, 'noChanges'],
	[/^变更 \S+，尚未合入，共 (\d+) 个文件：$/, 'pendingChanges', ['number']],
	[/^已合入 \d+ 个文件：(.*?)。.*$/, 'merged', ['path']],
	[/^本地网页预览已就绪：(.*)$/, 'previewReady', ['url']],
	[/^\(无输出\)$/, 'noOutput'],
	[/^未知工具: (.*)$/, 'unknownTool', ['text']],
	[/^工具参数无效：.*$/, 'badArguments'],
	[/^读取失败: (?:ENOENT.*|文件不存在.*)$/, 'fileMissing'],
	[/^.*(?:未找到匹配的 old_string|old_string 出现 \d+ 次).*$/, 'editNoMatch'],
];
/** What only concerns the model: how to go on from here. */
const REMARKS = /^(?:提示：|新标签已是活动标签|页面正在跳转|已没有打开的标签页|当前活动标签|先用 edit 修好|对话里会显示文件卡片|（截图已附上|到目前为止的输出：$|当前模型不能看图|核对后用 ApplyChanges|可以自己接着做|之前的检查是在副本|可以试试：|已得到的部分内容)/;
/** `- src/a.js（修改，+3/-1）` in a list of changes, and what stands for a missing title or address in the list of tabs. */
const smallWords = (line: string) => line.replace(/^(cmd_\w+)（(?:已.*?)）(.*)$/, '$1 · $2').replace(/^(- .+)（(?:新增|删除|修改)，(?:二进制|(\+\d+\/-\d+))）$/, (_all, path: string, lines?: string) => (lines ? `${path} (${lines})` : path))
	.replace(/^([→ ] #\d+ .*)$/, tab => tab.replace('(无标题)', '—').replace('(空白页)', '—').replace(' [加载中]', ' …'));
/** `- #id [preference·全局·置顶] words`, and `id=1 第1轮 ←当前 1 文件 2026/12/29 20:50:46 · 回滚前的状态`. */
const memoryLine = (line: string) => line.replace(/^(- #\S+ )\[(\w+)·(全局|项目\([^\]]*?\))(·置顶)?\]/, (_all, id: string, kind: string, scope: string, pinned?: string) =>
	`${id}[${[i18n.t(`settings.memory.kinds.${kind}`), i18n.t(scope === '全局' ? 'settings.memory.scopeGlobal' : 'settings.memory.scopeProject'), pinned && i18n.t('settings.memory.pin')].filter(Boolean).join(' · ')}]`);
const checkpointLine = (line: string) => line.replace(/^(\s*id=\d+) 第\d+轮 (←当前)? ?(\d+) 文件 (.*?)(?: · .*)?$/, (_all, id: string, now: string | undefined, files: string, time: string) =>
	`${id}${now ? ' ←' : ''} · ${i18n.t('toolOutput.files', { number: files })} · ${time}`);

/** Tools whose results are only the core's own words, never text of the person or of a page. */
const OWN_WORDS = /^(?:Computer|Checkpoint|RepoMap|ToolSearch|ApplyChanges|DeliverChanges|StartThread|ThreadControl|TaskCreate|TaskUpdate|TaskGet|MemorySave|MemoryForget|Schedule\w*|Automation\w*|TeamCreate|TeamDelete|TeamDocWrite|AgentCreate|AgentMessage|AgentHandoff)$/;

/** The Office tools list their remarks about the file for the model; the card shows the file itself. */
const OWN_FILES = /^(?:Word|Excel|PowerPoint)$/;

/** A result of Bash that says the command goes on, not how it ended. */
export const runsInBackground = (text: string) => /^(?:已在后台运行|命令在 .*已转到后台继续运行)，编号 cmd_/.test(text);

/** The text of a tool's result as the person sees it. What the tool read, found or printed stays untouched. */
export function shownToolOutput(text: string, { tool = '', failed = false }: { tool?: string; failed?: boolean } = {}): string {
	if (i18n.language === 'zh' || !HAN.test(text) || tool.startsWith('mcp__')) return text;
	// A command prints whatever it likes; there only whole sentences of the core are replaced.
	const ownError = failed && tool !== 'Bash';
	if (text.startsWith('当前没有可用的内置浏览器')) return i18n.t('toolOutput.unknownTool', { text: tool });
	let known = false;
	const lines = text.split('\n').filter(line => {
		const remark = REMARKS.test(line);
		known ||= remark;
		return !remark;
	}).map(line => {
		if (!HAN.test(line)) return line;
		for (const [pattern, key, names = []] of LINES) {
			const found = pattern.exec(line);
			if (!found) continue;
			known = true;
			return i18n.t(`toolOutput.${key}`, Object.fromEntries(names.map((name, index) => [name, (found.slice(index + 1).find(Boolean) ?? '').replace('（没有标题）', '—').replaceAll('、', ', ')])));
		}
		const shown = smallWords(checkpointLine(memoryLine(line)));
		if (shown !== line) known = true;
		return shown;
	});
	if (known) return (ownError || OWN_FILES.test(tool) ? lines.filter(line => !HAN.test(line) || i18n.language.startsWith('zh') && !text.includes(line)) : lines).join('\n').replace(/\n{3,}/g, '\n\n').trim();
	// An error, or a remark to the model: its outcome in one sentence, with the part that is not the core's.
	if (ownError) {
		const said = text.split(/[：；（）。\n]/).map(part => part.trim()).filter(part => !HAN.test(part) && /[A-Za-z]{2}/.test(part)).sort((a, b) => b.length - a.length)[0];
		return said ? `${i18n.t('toolOutput.failed')}\n${said}` : i18n.t('toolOutput.failed');
	}
	return OWN_WORDS.test(tool) ? i18n.t('toolOutput.done') : text;
}
