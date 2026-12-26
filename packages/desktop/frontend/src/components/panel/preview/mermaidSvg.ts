/** Draws a Mermaid diagram with the library the chat already uses. Rejects with the parser's message. */
export async function mermaidSvg(code: string, dark: boolean): Promise<string> {
	const { mermaid } = await import('@streamdown/mermaid');
	// A directive, because the library's settings are shared with the diagrams in the chat. A diagram that picks its own look keeps it.
	const own = /%%\{\s*init|^\s*(?:theme|config)\s*:/m.test(code);
	const look = own ? '' : `%%{init: ${JSON.stringify({ theme: dark ? 'dark' : 'default', fontFamily: 'system-ui' })}}%%\n`;
	const front = /^\s*---\s*\n[\s\S]*?\n---\s*\n/.exec(code)?.[0] ?? '';
	const { svg } = await mermaid.getMermaid().render(`covey-preview-${crypto.randomUUID()}`, front + look + code.slice(front.length));
	return svg;
}
