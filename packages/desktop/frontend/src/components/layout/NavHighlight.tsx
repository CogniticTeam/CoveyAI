/** Background of the selected sidebar row. It appears in place: the selection never slides between rows. */
export function NavHighlight({ active }: { active: boolean }) {
	if (!active) return null;
	return <span aria-hidden data-nav-highlight className="pointer-events-none absolute inset-0 rounded-[14px] bg-sidebar-accent shadow-[var(--nav-active-shadow)]" />;
}
