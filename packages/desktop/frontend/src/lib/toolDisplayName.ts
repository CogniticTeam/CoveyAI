/** Translate UI labels only; protocol names, arguments and results stay unchanged. */
const builtinToolNames = [
	'Bash',
	'BackgroundCommand',
	'Read',
	'Write',
	'Edit',
	'Glob',
	'Grep',
	'TaskCreate',
	'TaskUpdate',
	'TaskGet',
	'TaskList',
	'WebFetch',
	'WebSearch',
	'Browser',
	'WebPreview',
	'PageView',
	'Git',
	'RepoMap',
	'Checkpoint',
	'Lsp',
	'Search',
	'AskUserQuestion',
	'Computer',
	'Subagent',
	'SubagentControl',
	'ApplyChanges',
	'DeliverChanges',
	'StartThread',
	'ThreadControl',
	'ProjectMemory',
	'ProjectFiles',
	'MemorySave',
	'MemorySearch',
	'MemoryList',
	'MemoryForget',
	'TeamCreate',
	'AgentCreate',
	'AgentRun',
	'AgentMessage',
	'AgentHandoff',
	'AgentList',
	'TeamDocWrite',
	'TeamDocRead',
	'TeamDelete',
	'TodoWrite',
	'Skill',
	'Word',
	'Excel',
	'PowerPoint',
] as const;

/** Tools that do the same thing for the reader as one that has a name. */
const SAME_TOOL: Record<string, string> = { EditLines: 'Edit', ToolSearch: 'Search', ToolOutput: 'Read' };

export function getToolDisplayName(name: string, t: (key: string) => string): string {
	name = SAME_TOOL[name] ?? name;
	const builtin = builtinToolNames.find(tool => tool.toLowerCase() === name.toLowerCase());
	return builtin ? t(`tool.names.${builtin}`) : name;
}
