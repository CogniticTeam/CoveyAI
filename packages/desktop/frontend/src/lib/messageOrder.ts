// Where images and other attachments belong inside a message. Pure and typed structurally, so the
// bubble, the exports and the unit tests share one rule.

type Block = { type: string; text?: unknown };
type UserMessage<B> = { content: readonly B[]; metadata?: unknown };

/**
 * A user message's blocks in the order they were composed.
 *
 * Messages carrying `content_order: 'input'` are stored in that order. Older ones were always saved
 * as text followed by attachments, whatever the composer showed; there attachments sit above the
 * text, so that is where they go back to.
 */
export function orderedUserContent<B extends Block>(message: UserMessage<B>): B[] {
	const blocks = message.content.filter((block) => block.type !== 'text' || Boolean(String(block.text ?? '').trim()));
	if ((message.metadata as { content_order?: unknown } | null | undefined)?.content_order === 'input') return blocks;
	return [...blocks.filter((block) => block.type === 'data'), ...blocks.filter((block) => block.type !== 'data')];
}

/** Splits blocks into runs, so neighbouring attachments share one row and text keeps its place. */
export function attachmentRuns<B extends Block>(blocks: readonly B[]): { attachments: boolean; blocks: B[] }[] {
	const runs: { attachments: boolean; blocks: B[] }[] = [];
	for (const block of blocks) {
		const attachments = block.type === 'data';
		const last = runs.at(-1);
		if (attachments && last?.attachments) last.blocks.push(block);
		else runs.push({ attachments, blocks: [block] });
	}
	return runs;
}

/**
 * A task's tool rounds are summed up in one row after its progress notes. A round that returned
 * images ends its row right there instead, so a screenshot stays at the step it belongs to and later
 * notes follow it. Calls keep their order; without images there is still a single row at the end.
 */
export function mergeToolRounds<B extends Block, C>(
	blocks: readonly B[],
	callsOf: (block: B) => readonly C[] | null,
	hasMedia: (call: C) => boolean,
	toGroup: (calls: C[]) => B,
): B[] {
	const out: B[] = [];
	let pending: C[] = [];
	const flush = () => {
		if (pending.length) out.push(toGroup(pending));
		pending = [];
	};
	for (const block of blocks) {
		const calls = callsOf(block);
		if (!calls) {
			out.push(block);
			continue;
		}
		pending.push(...calls);
		if (calls.some(hasMedia)) flush();
	}
	flush();
	return out;
}
