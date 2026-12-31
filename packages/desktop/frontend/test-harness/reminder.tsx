// 无头验证用：真正的 RegionNotice 和全屏提醒，后面放一个带草稿的输入框。由 scripts/test-reminder-ui.mjs 构建和驱动，不进入应用包。
import { createRoot } from 'react-dom/client';

import '../src/index.css';
import '../src/styles/covey-design.css';
import { RegionNotice } from '@/components/auth/RegionNotice';
import { initializeI18n } from '@/i18n';

void initializeI18n().then(() => createRoot(document.getElementById('root')!).render(
	<RegionNotice><main className="p-10"><textarea id="draft" className="h-40 w-full border p-3" defaultValue="" /></main></RegionNotice>));
