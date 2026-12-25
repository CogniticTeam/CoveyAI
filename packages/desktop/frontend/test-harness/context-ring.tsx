// 无头验证用：把真正的 ContextRing 放进一个会裁切内容（overflow-hidden）的仿输入框底栏里，
// 由 scripts/test-context-ring-ui.mjs 构建和驱动，不进入应用包。
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';

import '../src/index.css';
import '../src/styles/covey-design.css';
import { ContextRing } from '@/components/chat/ContextRing';
import { initializeI18n } from '@/i18n';

type Usage = { used?: number | null; total?: number | null };
declare global { interface Window { __setUsage: (usage: Usage) => void; __ready: boolean } }

function Harness() {
	const [usage, setUsage] = useState<Usage>({ used: 48_200, total: 128_000 });
	useEffect(() => { window.__setUsage = setUsage; window.__ready = true; }, []);
	return (
		<div className="flex h-screen flex-col bg-background text-foreground">
			<div className="flex-1" />
			<div className="mx-auto mb-4 w-full max-w-3xl px-3">
				<div data-testid="composer" className="overflow-hidden rounded-2xl border border-border bg-card">
					<textarea className="block h-16 w-full resize-none bg-transparent p-3 text-sm outline-none" placeholder="输入消息…" />
					<div className="flex items-center gap-1 px-2 pb-2">
						<button type="button" data-testid="before" className="rounded-lg px-2 py-1 text-xs text-muted-foreground">权限</button>
						<div className="flex-1" />
						<ContextRing {...usage} />
						<button type="button" className="rounded-lg px-2 py-1 text-xs text-muted-foreground">发送</button>
					</div>
				</div>
			</div>
		</div>
	);
}

const params = new URLSearchParams(location.search);
document.documentElement.classList.toggle('dark', params.get('theme') === 'dark');
await initializeI18n();
createRoot(document.getElementById('root')!).render(<Harness />);
