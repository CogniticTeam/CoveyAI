import { useState } from 'react';
import { toast } from 'sonner';

import type { SkillCard } from '@/api';
import { hubApi } from '@/api';
import { ApiError } from '@/api/client';
import { useTranslation } from '@/i18n/useI18n';
import { hubErrorKey } from '@/lib/skillText';

/**
 * Installs one skill at a time. It goes straight through unless the source has
 * doubts about the skill, which only the user can wave aside (`asking`).
 */
export function useSkillInstall(hubName: string, onInstalled: () => void) {
	const { t } = useTranslation();
	const [busy, setBusy] = useState<string | null>(null);
	const [asking, setAsking] = useState<SkillCard | null>(null);

	const run = async (card: SkillCard, confirm = false) => {
		setBusy(card.id);
		try {
			await hubApi.skill.install(card.hub_id, card.id, confirm ? { confirm } : undefined);
			setAsking(null);
			onInstalled();
		} catch (error) {
			if (!(error instanceof ApiError)) throw error;
			if (!confirm && (error.code === 'skill_suspicious' || error.code === 'skill_unchecked')) {
				// The install has just asked for the same thing, so this comes from the cache.
				setAsking(await hubApi.skill.getCard(card.hub_id, card.id).catch(() => card));
				return;
			}
			setAsking(null);
			const key = hubErrorKey(error.code);
			toast.error(t(`skill.error.${key}.title`, { name: hubName }), { description: t(`skill.error.${key}.description`, { name: hubName }) });
		} finally {
			setBusy(null);
		}
	};
	return { busy, asking, run, cancel: () => setAsking(null) };
}
