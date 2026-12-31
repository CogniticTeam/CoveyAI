import { useRef, useState, type ReactNode } from 'react';

import { smallPhoto } from './photo';
import { Reminder, type ReminderPage } from './Reminder';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n/useI18n';
import { cloudFetch } from '@/utils/modelSync';

/** The wording of `reminder.consent`; the service refuses a photo without it. */
const CONSENT = '2026-12-29';
type Step = 'age1' | 'age2' | 'age3' | 'consent' | 'explain' | 'checking' | 'retry' | 'cleared' | 'review' | 'held' | 'failed';
const SHAPE = { age1: 'wave', age2: 'pause', age3: 'face', consent: 'face', explain: 'wave', checking: 'globe', retry: 'face', cleared: 'done', review: 'wave', held: 'closed', failed: 'apart' } as const;
const READING: Step[] = ['age1', 'age2', 'age3'];

/**
 * The reminder and check for people who say they are under 18. Only the account service opens it (AGE_CHECK, off).
 * `onDone(false)`: nothing was settled, because the check failed or waits; it is asked again at the next start.
 * `held`: nothing else goes on until then. The way out leads to what stays open: chats, plan, account and its deletion.
 */
export function AgeReminder({ held = false, onDone }: { held?: boolean; onDone: (settled: boolean) => void }) {
	const { t } = useTranslation();
	const [step, setStep] = useState<Step>('age1'), [statement, setStatement] = useState(''), [leaving, setLeaving] = useState(false);
	const picker = useRef<HTMLInputElement>(null);
	const leave = (settled: boolean) => { setLeaving(true); setTimeout(() => onDone(settled), 340); };

	const send = async (path: string, body: unknown) => {
		setStep('checking');
		try {
			const response = await cloudFetch('/account/age-check/' + path, { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(35_000) });
			const result = response.ok ? (await response.json())?.result : response.status === 409 ? 'cleared' : null;
			setStep(result === 'banned' ? 'held' : ['cleared', 'review', 'retry'].includes(result) ? result : 'failed');
		} catch { setStep('failed'); }
	};
	const photo = async (file?: File) => {
		if (!file) return;
		setStep('checking');
		const small = await smallPhoto(file).catch(() => null);
		if (small) await send('photo', { consent: CONSENT, photo: small }); else setStep('retry');
	};

	const take = <Button key="take" onClick={() => picker.current?.click()}>{t('reminder.agree')}</Button>;
	const other = <Button key="other" variant="secondary" onClick={() => setStep('explain')}>{t('reminder.other')}</Button>;
	const go = (to: Step) => <Button onClick={() => setStep(to)}>{t('authFlow.continue')}</Button>;
	const later = held && <Button key="later" variant="secondary" onClick={() => leave(false)}>{t('reminder.later')}</Button>;
	const actions: Record<Step, ReactNode> = {
		age1: go('age2'), age2: go('age3'), age3: <>{later}{go('consent')}</>,
		consent: <>{later}{other}{take}</>, retry: <>{later}{other}{take}</>, checking: null,
		explain: <><Button variant="secondary" onClick={() => setStep('consent')}>{t('authFlow.back')}</Button><Button disabled={statement.trim().length < 10} onClick={() => void send('statement', { statement: statement.trim() })}>{t('messageBubble.feedback.submit')}</Button></>,
		cleared: <Button onClick={() => leave(true)}>{t('authFlow.passkey.done')}</Button>,
		review: <Button onClick={() => leave(true)}>{t('authFlow.continue')}</Button>,
		// The account page behind holds the appeal.
		held: <Button onClick={() => { window.dispatchEvent(new Event('tora-enforcement-refresh')); leave(true); }}>{t('authFlow.appeal')}</Button>,
		failed: <Button onClick={() => leave(false)}>{t('authFlow.continue')}</Button>,
	};
	const page: ReminderPage = {
		id: step, shape: SHAPE[step], text: t('reminder.' + step), actions: actions[step],
		extra: step === 'explain' ? <textarea value={statement} maxLength={3000} aria-label={t('reminder.explain')} onChange={event => setStatement(event.target.value)} /> : undefined,
	};
	const reading = READING.indexOf(step);
	return <>
		<Reminder page={page} step={reading} steps={reading < 0 ? undefined : READING.length} leaving={leaving} />
		{/* A phone opens the front camera, a computer its photos. Desktop has no camera permission and does not ask for one. */}
		<input ref={picker} type="file" accept="image/*" capture="user" hidden onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; void photo(file); }} />
	</>;
}
