import { useEffect } from 'react';

import type { AgentView } from '@/api';
import { isChatModelAvailable, useAvailableModels } from '@/hooks/useAvailableModels';
import { useRoleModel } from '@/hooks/useRoleModel';
import { formatLocale } from '@/i18n';
import { useTranslation } from '@/i18n/useI18n';
import { canUseCoveyModel, coveyMonthlyExhausted, freeAnswersReturnAt, isBuiltinCredential, modelRequirementLabel, needsAllowance, quotaReturnsAt } from '@/lib/tochatModels';

const LAST_MODEL_KEY = 'tora-last-model:code-model';

/**
 * The model a quick question goes to: the one last chosen in the main window, under the rules of Covey mode. `blocked`
 * says why it cannot answer now, `note` what is different although it can. The wording is the main composer's.
 */
export function useQuickAskModel(agent: AgentView | undefined, online: boolean) {
	const { t, i18n } = useTranslation();
	const { groups, loading, builtinQuota: quota, builtinUnavailable, refetch } = useAvailableModels(false, true);
	const { model, selectModel } = useRoleModel({
		agentId: agent?.id ?? null, sessionId: null, groups, modelsLoading: loading,
		defaultModel: agent?.data.chat_model_config, checkpointKey: 'code-model',
	});
	useEffect(() => {
		const changed = (event: StorageEvent) => {
			if (event.key !== LAST_MODEL_KEY || !event.newValue) return;
			try { selectModel({ ...JSON.parse(event.newValue), parameters: {} }); } catch { /* The next window reads it again. */ }
		};
		window.addEventListener('storage', changed);
		return () => window.removeEventListener('storage', changed);
	}, [selectModel]);

	const official = isBuiltinCredential(model?.credential_id);
	const id = model?.model ?? '';
	const card = Object.values(groups).flat().find(item => item.credential.id === model?.credential_id)?.models.find(item => item.name === id);
	const label = (card?.label || id).split(' / ').at(-1) || id;
	const time = (at: Date | null) => at?.toLocaleString(formatLocale(i18n.language), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

	function whyBlocked(): string | null {
		if (loading) return null;
		if (!model) return t(Object.values(groups).some(items => items.some(item => item.models.length > 0)) ? 'llm-select.chooseModel' : 'llm-select.empty.description');
		if (!official) return isChatModelAvailable(groups, model) ? null : t('agentSection.modelUnavailable');
		if (quota?.enabled && !builtinUnavailable && canUseCoveyModel(id, quota)) return null;
		if (!online) return t('quickAsk.offline');
		const plan = modelRequirementLabel(id, quota?.models, t);
		if (plan) return plan;
		const freeAt = time(freeAnswersReturnAt(quota)), backAt = time(quota?.sharedPool ? quotaReturnsAt(quota) : null);
		if (quota?.usedUp) return freeAt ? t('quotaSettings.usedUpFree', { time: freeAt }) : backAt ? t('quotaSettings.usedUpSwitchUntil', { time: backAt }) : t('quotaSettings.usedUpSwitch');
		if (quota && (!quota.canUseAgent || needsAllowance(id, quota))) return backAt ? t('quotaSettings.usedUp', { time: backAt }) : t('applicationModes.limitReached');
		return t('applicationModes.connectError');
	}
	const blocked = whyBlocked();

	function whatDiffers(): string | null {
		if (loading || blocked || !official) return null;
		if (quota?.usedUp) {
			const backAt = time(quota.sharedPool ? quotaReturnsAt(quota) : null);
			return backAt ? t('quotaSettings.usedUpNoThinkingUntil', { time: backAt }) : t('quotaSettings.usedUpNoThinking');
		}
		if (coveyMonthlyExhausted(id, quota) && quota?.covey?.source === 'monthly') {
			return t('workspaceMode.chatOnly', { date: new Date(quota.covey.resetsAt).toLocaleDateString(formatLocale(i18n.language), { month: 'long', day: 'numeric' }) });
		}
		return null;
	}

	return {
		model, label, official, loading, refetch,
		blocked, note: whatDiffers(),
		/** Unknown counts as yes, as in the main composer: a picture is then sent as it is. */
		acceptsImages: !card || (card.input_types ?? []).some(type => type.startsWith('image/')),
	};
}
