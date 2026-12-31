import { getContentBlocks, type Msg } from '@agentscope-ai/agentscope/message';
import { useEffect, useRef } from 'react';
import { toast } from 'sonner';

import { useReading, useVoiceService } from '@/hooks/useVoice';
import { useTranslation } from '@/i18n/useI18n';
import { LiveReading, readsWithBreeze } from '@/lib/voice/readAloud';

/** Reads the reply that is being written, when the person switched that on. A reply that was already there is left alone. */
export function useLiveReading(message: Msg | undefined, streaming: boolean) {
	const { t } = useTranslation(), { live } = useReading();
	// Loads what the service offers: a chosen voice reads only while it is on that list.
	useVoiceService();
	const current = useRef<{ id: string; reading: LiveReading } | null>(null), finished = useRef<string | null>(null);
	const id = message?.role === 'assistant' ? message.id : undefined;
	useEffect(() => {
		if (!id) return;
		if (!streaming) {
			if (current.current?.id === id) { current.current.reading.update(textOf(message!), true); current.current = null; }
			finished.current = id;
			return;
		}
		if (current.current?.id !== id) {
			current.current?.reading.cancel();
			current.current = null;
			if (!live || !readsWithBreeze() || finished.current === id) return;
			current.current = { id, reading: new LiveReading(id, () => document.querySelector<HTMLElement>(`[data-reply="${CSS.escape(id)}"]`), () => toast.error(t('messageBubble.readAloud.failed'))) };
		}
		current.current.reading.update(textOf(message!), false);
	}, [id, live, message, streaming, t]);
	useEffect(() => () => current.current?.reading.cancel(), []);
}
const textOf = (message: Msg) => getContentBlocks(message, 'text').map(block => block.text).join('\n\n');
