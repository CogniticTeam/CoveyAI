import { Eye, EyeOff } from 'lucide-react';
import type { ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n/useI18n';
import { SecretScopeContext, useMaskedText, useSecretScope } from '@/lib/secretScope';
import { cn } from '@/lib/utils';

/** Shows or hides the credentials of one message or card. Always visible: it also says why there are dots. */
export function SecretRevealButton({ revealed, onToggle, className }: { revealed: boolean; onToggle: () => void; className?: string }) {
	const { t } = useTranslation();
	return (
		<Button type="button" variant="ghost" size="xs" aria-pressed={revealed} data-secret-reveal={revealed ? 'shown' : 'hidden'}
			className={cn('font-sans font-normal text-muted-foreground', className)}
			onClick={event => { event.stopPropagation(); onToggle(); }}>
			{revealed ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
			{revealed ? t('secretMask.hide') : t('secretMask.show')}
		</Button>
	);
}

/** Plain text with its credentials hidden. */
export function SecretText({ text }: { text: string }) {
	return <>{useMaskedText(text)}</>;
}

/** A scope for a card or panel: the button appears under the content when something is hidden. */
export function SecretArea({ children, className }: { children: ReactNode; className?: string }) {
	const { scope, found, revealed, toggle, areaProps } = useSecretScope();
	return (
		<SecretScopeContext.Provider value={scope}>
			<div className={className} {...areaProps}>
				{children}
				{found && <SecretRevealButton revealed={revealed} onToggle={toggle} className="-ms-2 mt-1 shrink-0 self-start" />}
			</div>
		</SecretScopeContext.Provider>
	);
}
