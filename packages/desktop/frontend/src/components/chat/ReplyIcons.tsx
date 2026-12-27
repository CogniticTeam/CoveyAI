/**
 * The icons under a reply, drawn as one set on a 40-unit grid (20 px on screen) with a 1.05 px line.
 * They are only as large as their button, so the row keeps its even 28 px step.
 */
import { cn } from '@/lib/utils';

function ReplyIcon({ className, children }: { className?: string; children: React.ReactNode }) {
	return (
		<svg viewBox="0 0 40 40" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={cn('size-5', className)}>
			{children}
		</svg>
	);
}

export const CopyIcon = () => (
	<ReplyIcon>
		<path d="M13 14.7h8.5a4 4 0 0 1 4 4v8.5a4 4 0 0 1-4 4H13a4 4 0 0 1-4-4v-8.5a4 4 0 0 1 4-4Z" />
		<path d="M15.4 14.7v-2.3a3.9 3.9 0 0 1 3.9-3.9H28a3.9 3.9 0 0 1 3.9 3.9v8.8a3.9 3.9 0 0 1-3.9 3.9h-2.5" />
	</ReplyIcon>
);

export const CopiedIcon = ({ className }: { className?: string }) => (
	<ReplyIcon className={className}><path d="M10.5 21.2 17 27.6 29.8 12.8" /></ReplyIcon>
);

/** Both hands in one icon. The chosen one is filled, in the stronger color. */
export function RatingIcon({ rating }: { rating: 1 | 0 | -1 }) {
	return (
		<ReplyIcon>
			<g className={cn(rating === 1 && 'text-foreground')} stroke="currentColor">
				{rating === 1 && <path fill="currentColor" d="M10.4 12.6 11.9 12.24 14.55 6.71 16.08 6.27A2.15 2.15 0 0 1 18.07 8.87L17.25 12.7H19.11A2.9 2.9 0 0 1 21.91 16.34L20.54 21.54A2.25 2.25 0 0 1 18.39 23.22L10.4 23.3Z" />}
				<path d="M6.5 18.5 6.47 15.57A2.4 2.4 0 0 1 8.38 13.2L10.53 12.76A2.55 2.55 0 0 0 12.32 11.36L14.55 6.71A.85.85 0 0 1 15.37 6.23L16.08 6.27A2.15 2.15 0 0 1 18.07 8.87L17.25 12.7H19.11A2.9 2.9 0 0 1 21.91 16.34L20.54 21.55A2.25 2.25 0 0 1 18.39 23.23L9.66 23.35A3.1 3.1 0 0 1 6.52 20.29Z" />
				<path d="M10.4 13v10" />
			</g>
			<g className={cn(rating === -1 && 'text-foreground')} stroke="currentColor">
				{rating === -1 && <path fill="currentColor" d="M26 16.8H29.6V27.2L28.44 27.61 25.78 32.47 24.84 33.38A1.7 1.7 0 0 1 22.11 31.89L22.5 27.2Z" />}
				<path d="M26 16.6 30.84 16.92A2.85 2.85 0 0 1 33.5 19.77V24.35A2.5 2.5 0 0 1 31.5 26.81L29.21 27.27A1.45 1.45 0 0 0 28.23 27.99L25.78 32.47A1.75 1.75 0 0 1 25.3 33.03L24.84 33.38A1.7 1.7 0 0 1 22.11 31.89L22.5 27.2H20.1" />
				<path d="M29.6 16.8v10.1" />
			</g>
		</ReplyIcon>
	);
}

export const ReadAloudIcon = () => (
	<ReplyIcon>
		<path d="M7.4 20.15V16.55A2.4 2.4 0 0 1 8.82 14.36L13.54 12.25A4.3 4.3 0 0 0 14.56 11.61L17.64 9.01A1.8 1.8 0 0 1 20.6 10.38V29.73A1.8 1.8 0 0 1 17.61 31.08L14.65 28.48A4.3 4.3 0 0 0 13.42 27.73L8.9 25.91A2.4 2.4 0 0 1 7.4 23.68Z" />
		<path d="M25.9 15.8Q28.9 19.9 26 24M31.2 13.5Q34.2 19.9 31.2 26.2" />
	</ReplyIcon>
);

export const StopReadingIcon = () => (
	<ReplyIcon><rect x="12.5" y="12.5" width="15" height="15" rx="3" fill="currentColor" /></ReplyIcon>
);

export const ShareIcon = () => (
	<ReplyIcon>
		<path d="M9.4 21.4v5a4.2 4.2 0 0 0 4.2 4.2h12.8a4.2 4.2 0 0 0 4.2-4.2v-5" />
		<path d="M14.5 14.9 20 9.5l5.5 5.4M20 9.5v13.4" />
	</ReplyIcon>
);

export const MoreIcon = () => (
	<ReplyIcon>
		{[10.6, 20, 29.4].map(x => <circle key={x} cx={x} cy="20" r="2.3" fill="currentColor" stroke="none" />)}
	</ReplyIcon>
);
