// For the choice of a reading voice in Settings: its sample, and the agreement asked before the first use.
import { Loader2, Play, Square } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { voiceApi, VoiceServiceError, type Voice } from '@/api/voice';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useTranslation } from '@/i18n/useI18n';
import { stopReadAloud } from '@/lib/voice/readAloud';

/** Plays one sample at a time and stops when Settings closes. */
function useSample() {
	const { t, i18n } = useTranslation(), [heard, setHeard] = useState<{ id: string; loading: boolean } | null>(null), current = useRef<{ stop: () => void } | null>(null);
	const stop = useCallback(() => { current.current?.stop(); current.current = null; setHeard(null); }, []);
	const play = async (voice: Voice) => {
		stop();
		stopReadAloud();
		const controller = new AbortController(), audio = new Audio();
		let url = '';
		const mine = current.current = { stop: () => { controller.abort(); audio.pause(); if (url) URL.revokeObjectURL(url); } };
		const over = () => { if (current.current === mine) stop(); };
		setHeard({ id: voice.id, loading: true });
		try {
			const blob = await voiceApi.sample(voice.id, controller.signal);
			if (current.current !== mine) return;
			audio.src = url = URL.createObjectURL(blob);
			audio.onended = audio.onerror = over;
			await audio.play();
			if (current.current === mine) setHeard({ id: voice.id, loading: false });
		} catch (error) {
			if (current.current !== mine) return;
			over();
			const code = error instanceof VoiceServiceError ? error.code : '';
			toast.error(/^(?:en|zh)/.test(i18n.language) && error instanceof VoiceServiceError && error.message ? error.message
				: t(code === 'network' ? 'speech.error.connection' : ['provider_busy', 'rate_limited'].includes(code) ? 'speech.error.busy' : 'speech.error.generic'));
		}
	};
	return { heard, play, stop };
}

/** Plays the recording of the chosen voice. */
export function SampleButton({ voice }: { voice: Voice }) {
	const { t } = useTranslation(), { heard, play, stop } = useSample(), mine = heard?.id === voice.id;
	useEffect(() => stop, [voice.id, stop]);
	return (
		<Button type="button" variant="ghost" size="icon" className="size-8 shrink-0 rounded-full" aria-pressed={mine} aria-label={mine ? t('speech.stop') : t('speech.playSample', { name: voice.name })} onClick={() => { if (mine) stop(); else void play(voice); }}>
			{mine && heard.loading ? <Loader2 className="animate-spin" /> : mine ? <Square className="size-3 fill-current" /> : <Play className="size-3.5 fill-current" />}
		</Button>
	);
}

/** Asked before the first text goes to Breeze. */
export function ConsentDialog({ onCancel, onAgree }: { onCancel: () => void; onAgree: () => void }) {
	const { t } = useTranslation();
	return (
		<Dialog open onOpenChange={open => { if (!open) onCancel(); }}>
			<DialogContent className="max-w-sm" showCloseButton={false} data-testid="voice-consent">
				<DialogHeader>
					<DialogTitle>{t('speech.consent.title')}</DialogTitle>
					<DialogDescription asChild><div className="space-y-2 leading-5">
						<p>{t('speech.consent.body')}</p>
						<p>{t('speech.consent.usage')}</p>
						<p><a className="underline underline-offset-3 hover:text-foreground" href="https://breezeblue.ai/legal/privacy" target="_blank" rel="noopener noreferrer">{t('speech.consent.policy')}</a></p>
					</div></DialogDescription>
				</DialogHeader>
				<DialogFooter><Button variant="ghost" onClick={onCancel}>{t('common.cancel')}</Button><Button autoFocus onClick={onAgree}>{t('speech.consent.agree')}</Button></DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
