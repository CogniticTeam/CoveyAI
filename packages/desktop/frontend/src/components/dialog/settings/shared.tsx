// Settings building blocks shared by every page: a light group title over
// hairline rows (name on the left, control on the right), and a disclosure
// that keeps professional parameters folded until asked for.
import { ChevronRight } from 'lucide-react';
import { useId, useState } from 'react';

import { cn } from '@/lib/utils';

export const apiBase = () => (localStorage.getItem('server_url') || 'http://127.0.0.1:3210').replace(/\/+$/, '');

export const apiUrl = (p: string) => `${apiBase()}${p}`;

/** Page title with optional actions; one height on every page, so the first row never jumps. */
export function PageHeader({ title, children, className }: { title: React.ReactNode; children?: React.ReactNode; className?: string }) {
	return (
		<header className={cn('mb-4 flex min-h-8 items-center justify-between gap-3', className)}>
			<h2 className="settings-section-title min-w-0 truncate">{title}</h2>
			{children && <div className="flex shrink-0 items-center gap-2">{children}</div>}
		</header>
	);
}

export function Row({
	title,
	description,
	children,
	className,
	...rest
}: {
	title: React.ReactNode;
	description?: React.ReactNode;
	children?: React.ReactNode;
	className?: string;
} & Omit<React.HTMLAttributes<HTMLDivElement>, 'title'>) {
	return (
		<div data-settings-row className={cn('flex min-h-11 items-center justify-between gap-6 border-b border-border py-2.5 last:border-b-0', className)} {...rest}>
			<div className="min-w-0">
				<div className="text-sm text-foreground">{title}</div>
				{description && <div className="mt-0.5 text-[12px] leading-[18px] text-muted-foreground">{description}</div>}
			</div>
			{children !== undefined && <div className="flex shrink-0 items-center gap-2">{children}</div>}
		</div>
	);
}

/** A group of rows under a light title. Renders nothing when it has no rows. */
export function Group({ title, children, className, ...rest }: { title?: React.ReactNode; children?: React.ReactNode; className?: string } & React.HTMLAttributes<HTMLElement>) {
	const id = useId();
	return (
		<section data-settings-group aria-labelledby={title ? id : undefined} className={cn('settings-group', className)} {...rest}>
			{title && <h3 id={id} className="settings-group-title">{title}</h3>}
			<div className="settings-group-body">{children}</div>
		</section>
	);
}

/** Folded professional parameters: one quiet row that opens in place. */
export function Disclosure({ title, children, defaultOpen = false, testId }: { title: React.ReactNode; children: React.ReactNode; defaultOpen?: boolean; testId?: string }) {
	const [open, setOpen] = useState(defaultOpen);
	const id = useId();
	return (
		<div data-settings-disclosure data-testid={testId} data-open={open ? 'true' : 'false'} className="border-b border-border last:border-b-0">
			<button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}
				className="flex min-h-11 w-full items-center gap-1.5 py-2.5 text-start text-sm text-muted-foreground transition-colors hover:text-foreground">
				<ChevronRight aria-hidden className={cn('size-4 shrink-0 transition-transform duration-200', open && 'rotate-90 rtl:-rotate-90')} />
				{title}
			</button>
			{open && <div id={id} className="settings-disclosure-body animate-in fade-in-0 slide-in-from-top-1 duration-200 ps-5.5 pb-2">{children}</div>}
		</div>
	);
}
