import type { ReviewComment } from './comments';

type Translate = (key: string, values?: Record<string, unknown>) => string;

/** The commented line with one line on each side, as a code block: the chat shows messages as Markdown. */
function excerpt({ line, text, before, after }: ReviewComment): string {
	const rows: [number, string][] = [
		...before.slice(0, 1).map((value): [number, string] => [line - 1, value]),
		[line, text],
		...after.slice(0, 1).map((value): [number, string] => [line + 1, value]),
	];
	const clip = (value: string) => (value.length > 300 ? `${value.slice(0, 300)}…` : value);
	const width = String(line + 1).length;
	const code = rows.map(([number, value]) => `${number === line ? '>' : ' '} ${String(number).padStart(width)} | ${clip(value)}`).join('\n');
	// Code that contains a fence itself needs a longer one around it.
	const fence = '`'.repeat(Math.max(3, ...(code.match(/`+/g) ?? []).map(run => run.length + 1)));
	return `${fence}text noLineNumbers\n${code}\n${fence}`;
}

/**
 * One message for the whole review: file, line, code and comment for each entry.
 *
 * `pathFor` turns a listed path into the one the AI uses, relative to its folder.
 */
export function reviewMessage(comments: ReviewComment[], note: string, pathFor: (path: string) => string, t: Translate): string {
	const entries = comments.map((comment, index) => {
		const place = t(comment.outdated ? 'review.message.outdated' : comment.side === 'old' ? 'review.message.removed' : 'review.message.line', { path: `\`${pathFor(comment.path)}\``, line: comment.line });
		return `**${index + 1}. ${place}**\n\n${excerpt(comment)}\n\n${comment.body}`;
	});
	return [t('review.message.intro'), ...entries, note.trim()].filter(Boolean).join('\n\n');
}
