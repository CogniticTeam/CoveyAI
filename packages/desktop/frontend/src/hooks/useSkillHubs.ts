import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';

import { hubApi } from '@/api';
import { useTranslation } from '@/i18n/useI18n';

const IN_CHINESE = new Set(['skillhub.cn', 'modelscope.cn']);

/**
 * The skill hubs registered on the server.
 *
 * Fixed at deploy time (`create_app(skill_hubs=[...])`) and cached for the
 * life of the tab, exactly like {@link useMCPHubs}. An empty list is the
 * normal state for a deployment that configured no hubs — not an error.
 */
export function useSkillHubs() {
	const { data, isPending, error, refetch } = useQuery({
		queryKey: ['skill-hubs'],
		queryFn: () => hubApi.skill.listHubs(),
		staleTime: Infinity,
	});

	// Two of the markets describe their skills only in Chinese: elsewhere the others come first.
	const chinese = useTranslation().i18n.language.startsWith('zh');
	const ordered = useMemo(() => (chinese || !data ? data ?? [] : [...data].sort((a, b) => Number(IN_CHINESE.has(a.hub_id)) - Number(IN_CHINESE.has(b.hub_id)))), [data, chinese]);

	return {
		hubs: ordered,
		loading: isPending,
		error: error as Error | null,
		refetch: () => void refetch(),
	};
}
