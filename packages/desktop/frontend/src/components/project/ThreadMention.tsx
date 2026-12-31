import type { AnchorHTMLAttributes } from 'react';

import { useProjectScope } from './ProjectScope';
import { StatusDot } from './ThreadStatus';
import { maskTitle } from '@/lib/secretScope';

/** The coordinator writes `[title](#thread-<id>)`; anything else is an ordinary link. */
const mentioned = (href?: string) => /#thread-([\w-]{8,64})$/.exec(href ?? '')?.[1];

/** A thread named in the middle of a sentence: its state as it is now, and a click opens it. */
function Mention({ href, children }: AnchorHTMLAttributes<HTMLAnchorElement>) {
	const scope = useProjectScope(), id = mentioned(href), thread = scope?.project.threads.find((item) => item.id === id);
	if (!id) return <a href={href} target="_blank" rel="noreferrer">{children}</a>;
	if (!scope || !thread) return <span className="font-medium">{children}</span>;
	return (
		<button type="button" data-testid="thread-mention" onClick={() => scope.openThread(id)}
			className="mx-0.5 inline-flex max-w-full items-center gap-1.5 rounded-md bg-accent px-1.5 py-px align-baseline text-[0.95em] font-medium text-foreground transition-colors hover:bg-[color-mix(in_oklab,var(--accent),var(--foreground)_8%)] focus-visible:outline-2 focus-visible:outline-ring">
			<StatusDot thread={thread} className="size-1.5" /><span className="truncate">{maskTitle(thread.title)}</span>
		</button>
	);
}
const LINKS = { a: Mention };

/** Only inside a project; every other conversation keeps the usual links. */
export const useThreadLinks = () => (useProjectScope() ? LINKS : undefined);
