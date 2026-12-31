import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import './index.css';
import './styles/fonts.css';
import './styles/covey-design.css';
import './styles/rtl.css';
import App from './App.tsx';
import { initializeI18n } from './i18n';
import { BootSplashCleanup } from '@/components/auth/BootSplashCleanup';
import { AppDirection } from '@/components/layout/AppDirection';
import { TooltipProvider } from '@/components/ui/tooltip.tsx';
import { startRemoteContent } from '@/lib/remoteContent';
import { uiFontsReady } from '@/lib/uiFonts';

await initializeI18n();
startRemoteContent();
await uiFontsReady(document.documentElement.lang);

createRoot(document.getElementById('root')!).render(
	<StrictMode>
		<AppDirection>
			<TooltipProvider>
				<BootSplashCleanup />
				<App />
			</TooltipProvider>
		</AppDirection>
	</StrictMode>,
);
