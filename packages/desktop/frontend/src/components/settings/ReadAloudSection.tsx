import { useState } from 'react';

import type { Voice } from '@/api/voice';
import { Group, Row } from '@/components/dialog/settings/shared';
import { ConsentDialog, SampleButton } from '@/components/settings/ReadAloudVoice';
import { DropdownSelect } from '@/components/ui/dropdown-select';
import { Switch } from '@/components/ui/switch';
import { useReading, useVoiceService } from '@/hooks/useVoice';
import { useTranslation } from '@/i18n/useI18n';
import { agreedTo, agreeTo, saveReading } from '@/lib/voice/local';

/** The value of Covey's own, free voice in the menu. */
const COVEY = 'covey';
const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2];

/** Which voice reads replies. Shown only where Breeze is offered; otherwise there is nothing to choose. */
export function ReadAloudSection() {
	const { t } = useTranslation(), service = useVoiceService().data, { voice, speed, live } = useReading(), [wanted, setWanted] = useState<Voice | null>(null);
	if (!service?.enabled || !service.allowed && !voice) return null;
	const voices = service.voices ?? [];
	const choose = (id: string) => {
		const next = voices.find(item => item.id === id);
		if (!next) saveReading({ voice: null, live: false });
		else if (agreedTo('breeze')) saveReading({ voice: next });
		else setWanted(next);
	};
	return (
		<Group title={t('speech.settings.title')} data-testid="read-aloud-settings">
			<Row title={t('speech.settings.voice')} description={t(voice ? 'speech.settings.breezeNote' : 'speech.settings.coveyNote')}>
				{voice && <SampleButton voice={voice} />}
				<DropdownSelect aria-label={t('speech.settings.voice')} className="w-56" menuHeight="25rem" value={voice?.id ?? COVEY} onChange={choose} options={[
					{ value: COVEY, label: t('speech.settings.covey') },
					...voices.map(({ id, name, gender }) => ({ value: id, label: gender ? `${name} · ${t(`speech.gender.${gender}`)}` : name })),
				]} />
			</Row>
			{voice && <>
				<Row title={t('speech.speed')}><DropdownSelect aria-label={t('speech.speed')} className="w-24" value={String(speed)} onChange={value => saveReading({ speed: Number(value) })} options={SPEEDS.map(value => ({ value: String(value), label: `${value}×` }))} /></Row>
				<Row title={t('speech.settings.live')} description={t('speech.settings.liveNote')}><Switch size="sm" aria-label={t('speech.settings.live')} checked={live} onCheckedChange={value => saveReading({ live: value })} /></Row>
			</>}
			{wanted && <ConsentDialog onCancel={() => setWanted(null)} onAgree={() => { agreeTo('breeze'); saveReading({ voice: wanted }); setWanted(null); }} />}
		</Group>
	);
}
