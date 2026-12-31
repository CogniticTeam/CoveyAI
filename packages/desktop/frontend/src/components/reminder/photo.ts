const SIDE = 512, LIMIT = 230_000;

/** A small JPEG drawn anew: the picture only, without the place, time and device a camera writes into the file. */
export async function smallPhoto(file: Blob): Promise<string> {
	const image = await createImageBitmap(file, { imageOrientation: 'from-image' });
	try {
		const scale = Math.min(1, SIDE / Math.max(image.width, image.height)), canvas = document.createElement('canvas');
		canvas.width = Math.max(1, Math.round(image.width * scale)); canvas.height = Math.max(1, Math.round(image.height * scale));
		const pen = canvas.getContext('2d')!;
		pen.fillStyle = '#fff'; pen.fillRect(0, 0, canvas.width, canvas.height);
		pen.drawImage(image, 0, 0, canvas.width, canvas.height);
		for (const quality of [.86, .7, .5]) { const data = canvas.toDataURL('image/jpeg', quality); if (data.length <= LIMIT) return data; }
		throw new Error('photo too large');
	} finally { image.close(); }
}
