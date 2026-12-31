/** Whether the interface runs from right to left (Arabic). `i18n/index.ts` keeps the document's direction. */
export const rightToLeft = (): boolean => typeof document !== 'undefined' && document.documentElement.dir === 'rtl';

/** A side named for a left-to-right interface, as it is on screen. */
export function sideOnScreen<Side extends string>(side: Side): Side | 'left' | 'right' {
	if (!rightToLeft()) return side;
	return side === 'left' ? 'right' : side === 'right' ? 'left' : side;
}

/** The arrow key that goes to the next item of a row: the left one in Arabic. */
export const forwardKey = () => (rightToLeft() ? 'ArrowLeft' : 'ArrowRight');
export const backwardKey = () => (rightToLeft() ? 'ArrowRight' : 'ArrowLeft');
