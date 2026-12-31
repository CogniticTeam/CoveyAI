import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import '../index.css';
import '../styles/fonts.css';
import '../styles/covey-design.css';
import '../styles/rtl.css';
import './quick-ask.css';
import { QuickAsk } from './QuickAsk';
import { AppDirection } from '@/components/layout/AppDirection';
import { TooltipProvider } from '@/components/ui/tooltip.tsx';
import { AudioProvider } from '@/context/AudioContext';
import { initializeI18n, LANGUAGE_PREFERENCE_KEY } from '@/i18n';
import { queryClient } from '@/lib/query-client';
import { startRemoteContent } from '@/lib/remoteContent';
import { uiFontsReady } from '@/lib/uiFonts';

await initializeI18n();
startRemoteContent();
await uiFontsReady(document.documentElement.lang);
// The language is chosen in the main window, which shares this storage.
window.addEventListener('storage', event => { if (event.key === LANGUAGE_PREFERENCE_KEY) void initializeI18n(); });

createRoot(document.getElementById('root')!).render(
	<StrictMode>
		<QueryClientProvider client={queryClient}>
			<AppDirection>
				<TooltipProvider>
					<AudioProvider>
						<QuickAsk />
					</AudioProvider>
				</TooltipProvider>
			</AppDirection>
		</QueryClientProvider>
	</StrictMode>,
);
