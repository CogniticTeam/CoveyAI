import { createContext, useContext } from 'react';
import { useParams } from 'react-router-dom';

/**
 * The conversation a message or a composer belongs to where the page's address does not say it: a project shows its own
 * chat and, beside it, one of its threads. `beside` marks the second one.
 */
export const ConversationScope = createContext<{ agentId: string; sessionId: string; beside: boolean } | null>(null);

export function useConversationIds(): { agentId?: string; sessionId?: string } {
	const params = useParams(), scope = useContext(ConversationScope);
	return scope ?? { agentId: params.agentId, sessionId: params.sessionId };
}
export const useIsBeside = () => useContext(ConversationScope)?.beside === true;

const HOLDER = '[data-conversation]';
let touched: Element | null = null;
if (typeof document !== 'undefined') {
	for (const type of ['focusin', 'pointerdown']) document.addEventListener(type, (event) => {
		const holder = (event.target as Element | null)?.closest?.(HOLDER);
		if (holder) touched = holder;
	}, true);
}

/**
 * With two composers on screen, one shortcut, drop or inserted text must reach one of them: the one under the pointer
 * (`at`), otherwise the one used last, otherwise the first.
 */
export function isForComposer(element: Element | null, at?: EventTarget | null): boolean {
	const own = element?.closest(HOLDER), all = [...document.querySelectorAll(HOLDER)].filter((item) => (item as HTMLElement).offsetParent !== null);
	if (!own || all.length < 2) return true;
	const under = at instanceof Element ? at.closest(HOLDER) : null;
	return own === (under ?? (touched && all.includes(touched) ? touched : all[0]));
}
