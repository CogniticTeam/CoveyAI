import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useSyncExternalStore } from 'react';

import { voiceApi, type VoiceCapabilities } from '@/api/voice';
import { useAccountSession } from '@/hooks/useAccountQuota';
import { SUBSCRIPTION_CHANGED } from '@/lib/accountSync';
import { onVoiceSettings, readingSettings, savedService, saveService } from '@/lib/voice/local';

/** What the service offers this account. Until it says that Breeze is on, nothing of it is shown. */
export function useVoiceService() {
	const session = useAccountSession(), client = useQueryClient();
	const query = useQuery<VoiceCapabilities>({
		queryKey: ['voice', 'service', session.version],
		enabled: !!session.token,
		staleTime: 5 * 60_000,
		refetchOnWindowFocus: true,
		initialData: savedService,
		initialDataUpdatedAt: 0,
		queryFn: async ({ signal }) => {
			const data = await voiceApi.capabilities(signal);
			saveService(data);
			return data;
		},
	});
	useEffect(() => {
		const refresh = () => void client.invalidateQueries({ queryKey: ['voice', 'service'] });
		window.addEventListener(SUBSCRIPTION_CHANGED, refresh);
		return () => window.removeEventListener(SUBSCRIPTION_CHANGED, refresh);
	}, [client]);
	return query;
}

let known = { text: '', value: readingSettings() };
const snapshot = () => {
	const value = readingSettings(), text = JSON.stringify(value);
	if (text !== known.text) known = { text, value };
	return known.value;
};
export const useReading = () => useSyncExternalStore(onVoiceSettings, snapshot);
