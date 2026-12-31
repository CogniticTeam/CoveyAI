import { Webhook } from 'lucide-react';

import type { HooksView } from '@/api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n/useI18n';

interface HooksPanelProps {
	hooks: HooksView | null;
	loading: boolean;
	onRefresh: () => void;
	onTrustProjectHooks?: (trust: boolean) => void;
}

/** 独立的钩子查看和项目级信任入口。 */
export function HooksPanel({ hooks, loading, onRefresh, onTrustProjectHooks }: HooksPanelProps) {
	const { t } = useTranslation();
	return (
		<div className="flex flex-1 flex-col gap-2 min-h-0 text-xs">
			<div className="flex items-center gap-x-1.5 px-1 text-muted-foreground">
				<Webhook className="size-3.5" />
				<span>{hooks?.rows.length ? t('hooksPanel.active', { count: hooks.rows.length }) : t('hooksPanel.none')}</span>
				<Button variant="ghost" size="sm" className="ms-auto" onClick={onRefresh} disabled={loading}>
					{t('hooksPanel.refresh')}
				</Button>
			</div>
			{hooks?.projectHooksPresent && !hooks.projectHooksTrusted ? (
				<div className="rounded-md border border-amber-500 bg-amber-50 dark:bg-amber-950 px-2 py-1.5">
					<p>{t('hooksPanel.untrusted')}</p>
					{onTrustProjectHooks ? <Button variant="outline" size="sm" className="mt-1.5" onClick={() => onTrustProjectHooks(true)}>{t('hooksPanel.trust')}</Button> : null}
				</div>
			) : null}
			{hooks?.projectHooksTrusted && hooks.projectHooksPresent ? (
				<div className="flex items-center gap-x-2 text-muted-foreground">
					<span>{t('hooksPanel.trusted')}</span>
					{onTrustProjectHooks ? <Button variant="ghost" size="sm" onClick={() => onTrustProjectHooks(false)}>{t('hooksPanel.revoke')}</Button> : null}
				</div>
			) : null}
			{(hooks?.rows ?? []).map((hook, index) => (
				<div key={index} className="rounded-md border px-2 py-1.5">
					<div className="flex items-center gap-x-2">
						<Badge variant="secondary">{hook.event}</Badge>
						<Badge variant="outline">{hook.matcher}</Badge>
						<span className="ms-auto text-muted-foreground">{hook.source}</span>
					</div>
					<div className="mt-1 truncate font-code text-muted-foreground" title={hook.command}>{hook.command}</div>
				</div>
			))}
			{(hooks?.errors ?? []).map((error, index) => <p key={index} className="text-rose-600 dark:text-rose-400">✗ {error}</p>)}
		</div>
	);
}
