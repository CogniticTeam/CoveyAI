import shapes from '@/assets/image-ideas/shapes.json';

const files = import.meta.glob<string>('../../assets/image-ideas/*.jpg', { eager: true, query: '?url', import: 'default' });

/** The pictures that come with the app, by the id of their idea. `shapes.json` has width and height, so nothing moves when they load. */
export const IDEA_PICTURES = Object.fromEntries(Object.entries(files).flatMap(([path, src]) => {
	const id = /([^/]+)\.jpg$/.exec(path)![1], shape = (shapes as Record<string, number[]>)[id];
	return shape ? [[id, { src, ratio: shape[1] / shape[0] }]] : [];
}));
