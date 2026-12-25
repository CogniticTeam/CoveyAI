// Reads the job stream (server-sent events). Every event is a complete snapshot, so a broken line or a lost
// event costs nothing: the next one, or a new connection, brings the whole state again.

export function createEventParser(onData: (event: string, data: string) => void) {
	let buffer = '', event = 'message', data: string[] = [];
	return (chunk: string) => {
		buffer += chunk;
		let end: number;
		while ((end = buffer.indexOf('\n')) >= 0) {
			const line = buffer.slice(0, end).replace(/\r$/, '');
			buffer = buffer.slice(end + 1);
			if (!line) {
				if (data.length) onData(event, data.join('\n'));
				event = 'message';
				data = [];
			} else if (line.startsWith('event:')) event = line.slice(6).trim();
			else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
		}
	};
}

/** Seconds to wait before the next connection: 1, 2, 4, 8, then 15. */
export const reconnectDelay = (attempt: number) => Math.min(15, 2 ** attempt) * 1000;
