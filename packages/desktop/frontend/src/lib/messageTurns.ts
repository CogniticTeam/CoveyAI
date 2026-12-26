import type { Msg } from '@agentscope-ai/agentscope/message';

import type { ReplyVersions } from '@/api/session';

/** Index of the question that `index` belongs to: itself, or the nearest one before it. */
export function lastUserIndex(msgs: Msg[], index: number): number {
	let at = index;
	while (at >= 0 && msgs[at].role !== 'user') at -= 1;
	return at;
}

/** Tools whose work stays behind when a question is asked again (same list as core/src/asapi/message-branch.js). */
const SIDE_EFFECTS = /^(Write|Edit|EditLines|Bash|Computer|Browser|Git)$|^mcp__/;

export const changedThings = (msgs: Msg[]) => msgs.some(message => message.content
	.some(block => block.type === 'tool_result' && block.state === 'success' && (SIDE_EFFECTS.test(block.name) || !!block.metadata?.office_file)));

/** Whether anything after the question at `index` worked on files or other apps. */
export const changedAfter = (msgs: Msg[], index: number) => changedThings(msgs.slice(index + 1));

/** A branch of a branch is still named after the conversation, not "(branch) (branch)". */
export const withoutBranchSuffix = (title: string) => title.replace(/(?:\s*[（(](?:分支|branch)[）)])+$/i, '');

/** The conversation as shown: earlier questions with the answer the user chose to look at. */
export function withViewedAnswers(msgs: Msg[], versions: Record<string, ReplyVersions>, viewing: Record<string, number>): { msgs: Msg[]; viewed: Set<string> } {
	const viewed = new Set<string>();
	if (!Object.keys(viewing).length) return { msgs, viewed };
	const shown: Msg[] = [];
	for (let at = 0; at < msgs.length; at += 1) {
		const message = msgs[at];
		shown.push(message);
		const answer = message.role === 'user' ? versions[message.id]?.items[viewing[message.id]]?.messages : null;
		if (!answer) continue;
		answer.forEach(item => { shown.push(item); viewed.add(item.id); });
		while (at + 1 < msgs.length && msgs[at + 1].role !== 'user') at += 1;
	}
	return { msgs: shown, viewed };
}
