// The parts of the interface that remote content changes, on one page; see scripts/test-remote-content-ui.mjs.
import { QueryClientProvider } from '@tanstack/react-query';
import { createRoot } from 'react-dom/client';

import '../src/index.css';
import '../src/styles/covey-design.css';
import { SubscriptionSection } from '@/components/dialog/SubscriptionSection';
import { ConsentDialog } from '@/components/settings/ReadAloudVoice';
import { initializeI18n, setAppLanguage } from '@/i18n';
import { useTranslation } from '@/i18n/useI18n';
import { queryClient } from '@/lib/query-client';
import { startRemoteContent, useRemoteContent } from '@/lib/remoteContent';
import { coveyLink } from '@/lib/remoteContentState';
import { officialModelName } from '@/lib/tochatModels';
import { agreedTo, agreeTo } from '@/lib/voice/local';

await initializeI18n();
startRemoteContent();
Object.assign(window, { setAppLanguage, agreedTo: () => agreedTo('breeze') });
function Page() {
	const { t } = useTranslation(), content = useRemoteContent(), asks = new URLSearchParams(location.search).has('consent');
	const facts = { revision: content.revision, terms: coveyLink('terms'), model: officialModelName('deepseek-flash'), region: t('reminder.region2', { place: 'X' }), night: t('chat.greetingNightLines', { returnObjects: true }) };
	return <main className="mx-auto max-w-3xl p-8"><SubscriptionSection /><pre id="facts" className="hidden">{JSON.stringify(facts)}</pre>{asks && <ConsentDialog onCancel={() => {}} onAgree={() => agreeTo('breeze')} />}</main>;
}
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={queryClient}><Page /></QueryClientProvider>);
