import { useCallback, useState } from 'react';

import type { ChatModelConfig } from '@/api';
import { isChatModelAvailable, type CredentialWithModels } from '@/hooks/useAvailableModels';
import { TOCHAT_MODELS, withCurrentOfficialModel } from '@/lib/tochatModels';
import { restoreUIState, useUICheckpoint } from '@/lib/uiCheckpoint';
import { modelAllowedIn, type WorkspaceMode } from '@/lib/workspaceMode';

interface Options {
	agentId: string | null;
	sessionId: string | null;
	sessionModel?: ChatModelConfig | null;
	defaultModel?: ChatModelConfig | null;
	groups: Record<string, CredentialWithModels[]>;
	modelsLoading: boolean;
	checkpointKey: string;
	draftKey?: string;
	pending?: boolean;
	/** The mode a new conversation starts in; it never starts on a model that mode does not offer. */
	workspaceMode?: WorkspaceMode;
}

function readRememberedModel(key: string): ChatModelConfig | null {
	try {
		const saved = JSON.parse(localStorage.getItem(key) ?? 'null');
		if (saved && typeof saved.type === 'string' && saved.type && typeof saved.credential_id === 'string' && typeof saved.model === 'string' && saved.model) {
			return { type: saved.type, credential_id: saved.credential_id, model: saved.model, parameters: {} };
		}
	} catch { /* A saved preference must never prevent startup. */ }
	return null;
}

export function useRoleModel({ agentId, sessionId, sessionModel: savedSessionModel, defaultModel: savedDefaultModel, groups, modelsLoading, checkpointKey, draftKey = '', pending = false, workspaceMode }: Options) {
	const sessionModel = withCurrentOfficialModel(savedSessionModel);
	const defaultModel = withCurrentOfficialModel(savedDefaultModel);
	const scope = `${agentId ?? ''}:${draftKey}`;
	const preferenceKey = `tora-last-model:${checkpointKey}`;
	const [remembered, setRemembered] = useState(() => withCurrentOfficialModel(readRememberedModel(preferenceKey)));
	const [draft, setDraft] = useState(() => ({
		scope,
		model: !sessionId && !pending ? withCurrentOfficialModel(restoreUIState<ChatModelConfig | null>(checkpointKey, null)) : null,
	}));
	const [created, setCreated] = useState<{ scope: string; sessionId: string; model: ChatModelConfig | null } | null>(null);
	const explicitModel = draft.scope === scope ? draft.model : null;
	const handoff = created?.scope === scope && created.sessionId === sessionId ? created.model : null;
	const inheritedModel = remembered && (modelsLoading || isChatModelAvailable(groups, remembered)) ? remembered : defaultModel;
	const draftModel = explicitModel ?? inheritedModel ?? null;
	// The refused choice is kept for the other mode; here the conversation starts on DeepSeek of the same source.
	const permittedDraft = draftModel && workspaceMode && !modelAllowedIn(workspaceMode, draftModel)
		? { type: draftModel.type, credential_id: draftModel.credential_id, model: TOCHAT_MODELS[0].id, parameters: {} } : draftModel;
	const model = pending ? null : sessionId
		? (sessionModel !== undefined ? sessionModel : handoff)
		: permittedDraft;

	useUICheckpoint(checkpointKey, !sessionId && !pending ? explicitModel : null);

	const selectModel = useCallback((next: ChatModelConfig) => {
		const preference = { type: next.type, credential_id: next.credential_id, model: next.model };
		setRemembered({ ...preference, parameters: {} });
		setDraft({ scope, model: sessionId ? null : next });
		try { localStorage.setItem(preferenceKey, JSON.stringify(preference)); } catch { /* Storage failure must not block model selection. */ }
	}, [scope, sessionId, preferenceKey]);
	const sessionCreated = useCallback((id: string) => {
		setCreated({ scope, sessionId: id, model });
		setDraft({ scope, model: null });
	}, [scope, model]);

	return { model, selectModel, sessionCreated };
}
