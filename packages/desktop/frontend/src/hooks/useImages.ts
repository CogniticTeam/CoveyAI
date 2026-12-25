import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useSyncExternalStore } from 'react';

import { imagesApi, type ImageCapabilities, type ImagePage, type ImageTemplateCatalog, type ImageWatermark } from '@/api/images';
import { useAccountSession } from '@/hooks/useAccountQuota';
import { useTranslation } from '@/i18n/useI18n';
import { SUBSCRIPTION_CHANGED } from '@/lib/accountSync';
import { IMAGES_CHANGED, libraryKey, refreshLibrary, resumeJobs } from '@/lib/images/jobs';
import { readSaved, writeSaved } from '@/lib/images/localData';

/** What the service offers this account. The last answer stands in while a new one is read, or when offline. Its entry in the
 * sidebar does not wait for it: the page itself says when the service cannot be reached or is switched off. */
export function useImageService() {
	const { i18n } = useTranslation();
	const session = useAccountSession(), client = useQueryClient();
	const queryKey = ['images', 'service', session.version, i18n.language];
	const query = useQuery({
		queryKey,
		enabled: !!session.token,
		staleTime: 5 * 60_000,
		refetchOnWindowFocus: true,
		// One lost request must not leave the page without its models.
		refetchInterval: query => (query.state.status === 'error' ? 30_000 : false),
		// After a change of language the answer in the other one is better than none.
		initialData: () => readSaved<ImageCapabilities>(`service.${i18n.language}`) ?? readSaved<ImageCapabilities>('service'),
		initialDataUpdatedAt: 0,
		queryFn: async ({ signal }) => {
			const data = await imagesApi.capabilities(signal);
			writeSaved(`service.${i18n.language}`, data);
			writeSaved('service', data);
			return data;
		},
	});
	useEffect(() => {
		// A plan opens or closes models.
		const refresh = () => void client.invalidateQueries({ queryKey: ['images', 'service'] });
		window.addEventListener(SUBSCRIPTION_CHANGED, refresh);
		return () => window.removeEventListener(SUBSCRIPTION_CHANGED, refresh);
	}, [client]);
	return query;
}

export const watermarkKey = ['images', 'watermark'] as const;
/** The account's choice, as the service last answered it. `data` is null or missing while the choice is not offered. */
export function useImageWatermark() {
	const { i18n } = useTranslation();
	const session = useAccountSession(), client = useQueryClient(), offered = useImageService().data?.enabled === true;
	const query = useQuery({
		queryKey: [...watermarkKey, session.version, i18n.language],
		enabled: !!session.token && offered,
		refetchOnMount: 'always',
		initialData: () => readSaved<ImageWatermark>(`watermark.${i18n.language}`),
		initialDataUpdatedAt: 0,
		queryFn: async ({ signal }) => {
			const data = await imagesApi.watermark(signal);
			writeSaved(`watermark.${i18n.language}`, data);
			return data;
		},
	});
	useEffect(() => {
		const refresh = () => void client.invalidateQueries({ queryKey: watermarkKey });
		window.addEventListener('covey-images-watermark-changed', refresh);
		return () => window.removeEventListener('covey-images-watermark-changed', refresh);
	}, [client]);
	return { ...query, data: offered ? query.data ?? null : null };
}

export function useImageTemplates() {
	const { i18n } = useTranslation();
	const session = useAccountSession();
	return useQuery({
		queryKey: ['images', 'templates', session.version, i18n.language],
		enabled: !!session.token,
		staleTime: 60 * 60_000,
		initialData: () => readSaved<ImageTemplateCatalog>(`templates.${i18n.language}`),
		initialDataUpdatedAt: 0,
		queryFn: async ({ signal }) => {
			const data = await imagesApi.templates(signal);
			writeSaved(`templates.${i18n.language}`, data);
			return data;
		},
	});
}

/** Every picture the account made, newest first, a page at a time. */
export function useImageLibrary() {
	const session = useAccountSession(), client = useQueryClient();
	const query = useInfiniteQuery({
		queryKey: [...libraryKey, session.version],
		enabled: !!session.token,
		initialPageParam: null as string | null,
		getNextPageParam: (page: ImagePage) => page.nextCursor,
		initialData: () => {
			const first = readSaved<ImagePage>('library');
			return first && { pages: [first], pageParams: [null] };
		},
		initialDataUpdatedAt: 0,
		// The effect below refreshes with one request instead of reading every loaded page again.
		refetchOnMount: false,
		queryFn: async ({ pageParam, signal }) => {
			const page = await imagesApi.library(pageParam, signal);
			if (pageParam === null) writeSaved('library', page);
			return page;
		},
	});
	useEffect(() => {
		const changed = () => {
			if (client.getQueryData([...libraryKey, session.version])) void refreshLibrary().catch(() => { /* The loaded pictures stay. */ });
			else if (client.getQueryState([...libraryKey, session.version])?.status === 'error') void client.refetchQueries({ queryKey: libraryKey });
			void resumeJobs().catch(() => { /* Read again on the next event or visit. */ });
		};
		changed();
		window.addEventListener(IMAGES_CHANGED, changed);
		window.addEventListener('online', changed);
		return () => {
			window.removeEventListener(IMAGES_CHANGED, changed);
			window.removeEventListener('online', changed);
		};
	}, [client, session.version]);
	return query;
}

function subscribeOnline(listener: () => void) {
	window.addEventListener('online', listener);
	window.addEventListener('offline', listener);
	return () => {
		window.removeEventListener('online', listener);
		window.removeEventListener('offline', listener);
	};
}
export const useOnline = () => useSyncExternalStore(subscribeOnline, () => navigator.onLine);
