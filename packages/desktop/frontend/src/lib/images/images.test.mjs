import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

import { createEventParser, reconnectDelay } from './events.ts';
import { shuffledRound } from './hints.ts';
import { columnCount, layoutCollage, matchesSearch, MAX_TRIM, moveInCollage, ratioOf, standsOut, visibleItems } from './collage.ts';
import { dotField } from './dots.ts';
import { FLOCK_COUNT, FLOCK_HOLD, FLOCK_SHAPES, FLOCK_TURN, flockDistance, flockPlaces, flockRandom, flockSeeds, flockStage } from './flock.ts';
import { estimatePercent, expectedSeconds, jobEnded, jobPercent, lastPercent, progressClass } from './progress.ts';
import { discoverIdeas, IDEAS, ORDER } from './ideas.ts';
import { expected as iosIdeas, target as iosIdeasFile } from '../../../../../../ios/scripts/sync-image-ideas.mjs';
import { readLocale } from '../../../../../../scripts/lib/locales.mjs';

const mixed = Array.from({ length: 300 }, (_, index) => ({ ratio: [4 / 3, 0.75, 1, 16 / 9, 3 / 4, 1, 2 / 3, 1.5, 9 / 16, 3 / 7][(index * 7 + Math.floor(index / 9)) % 10], large: standsOut('img_' + index) }));
const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

test('large and small pictures stand together without gaps, overlaps or distortion', () => {
	for (const width of [480, 944, 1092, 1500, 2300]) {
		const { items, columns } = layoutCollage(mixed, width);
		const bigs = items.filter(item => item.span === 2).length;
		assert.ok(bigs > 30 && bigs < 240, `${width}: ${bigs} large ones`);
		items.forEach((item, index) => {
			assert.ok(item.x >= 0 && item.x + item.width <= width + 1);
			// At most a tenth of one side is trimmed.
			const change = item.height / item.width / Math.min(2.4, Math.max(0.4, mixed[index].ratio));
			assert.ok(change > 1 - MAX_TRIM - 0.02 && change < 1 + MAX_TRIM + 0.02, `${width}: ${change}`);
			for (let other = Math.max(0, index - 40); other < index; other++) assert.ok(!overlaps(item, items[other]), `${width}: ${other} and ${index}`);
			// Whatever is above ends exactly one gap higher.
			if (item.y > 0) {
				const above = items.slice(0, index).filter(one => one.x < item.x + item.width && item.x < one.x + one.width && one.y < item.y);
				for (const left of [0.25, 0.75].map(part => item.x + item.width * part)) {
					const near = Math.max(...above.filter(one => one.x <= left && one.x + one.width > left).map(one => one.y + one.height));
					assert.ok(Math.abs(item.y - near - 12) <= 1, `${width}: a gap of ${item.y - near} above ${index}`);
				}
			}
		});
		assert.ok(columns >= 2);
	}
});

test('all pictures together finish on one straight line, whatever their number and the width', () => {
	let rows = 0;
	for (const width of [480, 640, 944, 1092, 1240, 1500, 2300]) for (let count = 1; count <= 90; count += count < 20 ? 1 : 7) for (const set of [mixed.slice(count, count * 2), mixed.slice(0, count).map((item, index) => ({ ratio: 4 / 3, large: index % 5 === 0 }))]) {
		const { items, columns, columnWidth } = layoutCollage(set, width, { ends: true }), bottom = Math.max(...items.map(item => item.y + item.height)), where = `${width} wide, ${count} pictures`;
		assert.equal(items.length, count);
		// Under every column the last thing is a picture that ends on the line.
		for (let column = 0; column < columns; column++) {
			const x = column * (columnWidth + 12) + columnWidth / 2, own = items.filter(item => item.x <= x + 7 && item.x + item.width >= x - 7);
			const end = Math.max(0, ...own.map(item => item.y + item.height));
			// Too few pictures to fill the width end early on the right, never lower.
			if (end) assert.ok(Math.abs(end - bottom) <= 1, `${where}: column ${column} ends at ${end}, the page at ${bottom}`);
			else assert.ok(count <= columns + 2, `${where}: column ${column} is empty`);
		}
		items.forEach((item, index) => {
			assert.ok(item.x >= 0 && item.x + item.width <= width + 1, where);
			const change = item.height / item.width / Math.min(2.4, Math.max(0.4, set[index].ratio));
			assert.ok(change > 0.84 && change < 1.16, `${where}: ${change}`);
			for (let other = Math.max(0, index - 30); other < index; other++) assert.ok(!overlaps(item, items[other]), `${where}: ${other} and ${index}`);
		});
		rows++;
	}
	assert.ok(rows > 400);
});

test('finishing the page moves only its end', () => {
	const open = layoutCollage(mixed, 1092).items, ended = layoutCollage(mixed, 1092, { ends: true }).items;
	assert.deepEqual(open.slice(0, 260), ended.slice(0, 260));
});

test('more pictures below leave those above in place, and a new one keeps the sizes of the old', () => {
	const few = layoutCollage(mixed.slice(0, 120), 1092).items, many = layoutCollage(mixed, 1092).items;
	assert.deepEqual(few.slice(0, 90), many.slice(0, 90));
	assert.deepEqual(['a', 'b', 'job_1', 'job_2'].map(standsOut), ['a', 'b', 'job_1', 'job_2'].map(standsOut));
	const share = Array.from({ length: 2000 }, (_, index) => standsOut('job_' + index)).filter(Boolean).length / 2000;
	assert.ok(share > 0.18 && share < 0.32, String(share));
});

test('odd sizes do not break the page', () => {
	assert.deepEqual([300, 500, 944, 1092, 1500].map(width => columnCount(width)), [2, 3, 4, 5, 7]);
	assert.ok(layoutCollage([NaN, 0, 40, 0.01].map(ratio => ({ ratio })), 1000).items.every(item => item.height > 0 && item.height <= item.width * 2.6));
	assert.equal(layoutCollage([], 1000).height, 0);
	assert.equal(layoutCollage([{ ratio: 1 }], 0).items[0].width, 0);
});

test('only pictures near the window are drawn', () => {
	const layout = layoutCollage(new Array(4000).fill({ ratio: 1 }), 1100), visible = visibleItems(layout, 100_000, 101_000);
	assert.ok(visible.length > 8 && visible.length < 60, String(visible.length));
});

test('arrow keys go to a neighbour on that side, from large pictures too', () => {
	const layout = layoutCollage(mixed.slice(0, 60), 1092);
	for (let from = 0; from < 60; from++) {
		const at = layout.items[from];
		const next = key => layout.items[moveInCollage(layout, from, key)];
		assert.ok(next('ArrowRight') === at || next('ArrowRight').x >= at.x + at.width);
		assert.ok(next('ArrowLeft') === at || next('ArrowLeft').x + next('ArrowLeft').width <= at.x);
		assert.ok(next('ArrowDown') === at || next('ArrowDown').y >= at.y + at.height);
		assert.ok(next('ArrowUp') === at || next('ArrowUp').y + next('ArrowUp').height <= at.y);
	}
	assert.equal(moveInCollage(layout, 2, 'End'), 59);
	assert.equal(moveInCollage(layout, 7, 'Home'), 0);
	assert.equal(moveInCollage(layout, 99, 'ArrowDown'), 0, 'a picture that is gone');
});

test('the dot field kept for machines without WebGL', () => {
	const dots = dotField(300, 400, 0);
	// 300 wide: 21 steps of 13.33 in 280; 400 high: 28 steps in 380. The four corners are empty.
	assert.equal(dots.length, 22 * 29 - 4);
	assert.ok(Math.abs(dots[1].x - dots[0].x - 40 / 3) < 1e-9);
	assert.ok(dots.every(dot => dot.core >= 0 && dot.core <= 1.1));
	const near = (x, y, field) => field.reduce((best, dot) => Math.hypot(dot.x - x, dot.y - y) < Math.hypot(best.x - x, best.y - y) ? dot : best);
	assert.ok(near(81, 88, dots).core > 1 && near(228, 288, dots).core > 1, 'two deeper patches');
	assert.equal(near(290, 30, dots).core, 0);
	assert.notDeepEqual(dots.map(dot => dot.core), dotField(300, 400, 3).map(dot => dot.core), 'they drift');
	assert.deepEqual(dotField(25, 25, 0), []);
});

test('search ignores case, width and order of words', () => {
	assert.ok(matchesSearch('', null));
	assert.ok(matchesSearch('ＣＡＴ red', 'A red Cat'));
	assert.ok(matchesSearch('狐狸', '一只狐狸提着灯笼'));
	assert.ok(!matchesSearch('狐狸 猫', '一只狐狸提着灯笼'));
	assert.ok(!matchesSearch('x', undefined, null));
});

test('shapes', () => {
	assert.equal(ratioOf('3:4'), 4 / 3);
	for (const none of ['auto', undefined, '0:4', 'x']) assert.equal(ratioOf(none), null);
});

test('the job stream survives any split, comments and Windows line ends', () => {
	const text = ': ping\n\nevent: job.updated\nid: 1\ndata: {"a":"中文"}\n\nevent: job.completed\r\ndata: {"b":1,\r\ndata: "c":2}\r\n\r\ndata: unfinished';
	for (const size of [1, 7, text.length]) {
		const seen = [], parse = createEventParser((event, data) => seen.push([event, JSON.parse(data)]));
		for (let at = 0; at < text.length; at += size) parse(text.slice(at, at + size));
		assert.deepEqual(seen, [['job.updated', { a: '中文' }], ['job.completed', { b: 1, c: 2 }]]);
	}
	assert.deepEqual([0, 1, 2, 3, 4, 9].map(reconnectDelay), [1000, 2000, 4000, 8000, 15000, 15000]);
});

test('thirty changing lines in every language, each once a round', () => {
	const all = ['zh', 'zh-TW', 'zh-HK', 'en', 'en-GB'].map(name => readLocale(name).images.hints);
	for (const lines of all) {
		assert.equal(lines.length, 30);
		assert.equal(new Set(lines).size, 30);
		assert.ok(lines.every(line => line.trim()));
	}
	assert.notDeepEqual(all[0], all[1]);
	for (let last = 0; last < 30; last++) {
		const round = shuffledRound(30, last);
		assert.deepEqual([...round].sort((a, b) => a - b), Array.from({ length: 30 }, (_, index) => index));
		assert.notEqual(round[0], last);
	}
});

test('every idea has its picture, with the hidden AI label, a shape and words in three languages', () => {
	const folder = new URL('../../assets/image-ideas/', import.meta.url), shapes = JSON.parse(readFileSync(new URL('shapes.json', folder), 'utf8'));
	const files = readdirSync(folder).filter(name => name.endsWith('.jpg')).map(name => name.slice(0, -4));
	assert.deepEqual([...ORDER].sort(), files.sort());
	assert.deepEqual(Object.keys(shapes).sort(), files);
	for (const id of files) assert.ok(readFileSync(new URL(id + '.jpg', folder)).includes('AIGC'), id);
	for (const idea of IDEAS) {
		assert.ok([...idea.title, ...idea.prompt].length === 6 && [...idea.title, ...idea.prompt].every(text => text.trim()), idea.id);
		// What is asked for when the idea is used has the shape that is shown.
		assert.ok(Math.abs(shapes[idea.id][1] / shapes[idea.id][0] / ratioOf(idea.aspectRatio) - 1) < 0.02, idea.id);
	}
	const template = { id: 'film-look', category: 'photo', title: 'a', prompt: 'b', aspectRatio: 'auto', needsPhoto: true, thumb: 'https://x/marked.jpg', image: 'https://x/marked.jpg' };
	const catalog = { categories: [{ id: 'photo', title: 'Photos' }], templates: [template, { ...template, id: 'new-one' }] }, pictures = Object.fromEntries(files.map(id => [id, { src: '/' + id, ratio: 1 }]));
	const shown = discoverIdeas(catalog, 'zh-HK', pictures);
	assert.equal(shown.find(idea => idea.id === 'film-look').thumb, '/film-look', 'the picture of the app, without a watermark');
	assert.equal(shown.at(-1).id, 'new-one');
	assert.ok(shown.every(idea => idea.category === 'photo'), 'only categories the service has');
	assert.equal(shown.find(idea => idea.id === 'ramen-steam').title, '熱湯麵');
	assert.equal(discoverIdeas(catalog, 'en-GB', pictures).find(idea => idea.id === 'ramen-steam').title, 'Hot ramen');
	assert.equal(discoverIdeas(catalog, 'zh', {}).length, 2, 'no idea without its picture');
});

test('the iOS app shows the same ideas in the same order', () => {
	// Written by `node ios/scripts/sync-image-ideas.mjs`; the pictures are this folder itself.
	assert.equal(readFileSync(iosIdeasFile, 'utf8'), iosIdeas());
});

test('the flock: the same birds on every device, and a ring of formations without a seam', () => {
	// ios/Tests checks the same numbers, so both apps place their birds alike.
	const random = flockRandom(20261223);
	assert.deepEqual([random(), random(), random()].map(value => value.toFixed(6)), ['0.522218', '0.491478', '0.815355']);
	assert.equal(flockSeeds().length, FLOCK_COUNT * 4);
	for (let shape = 0; shape < FLOCK_SHAPES.length; shape++) {
		const places = flockPlaces(shape);
		assert.equal(places.length, FLOCK_COUNT * 3);
		assert.ok(places.every(Number.isFinite));
		assert.deepEqual([...flockPlaces(shape).slice(0, 9)], [...places.slice(0, 9)], 'made the same way each time');
	}
	// Every formation is left for the next one, the last for the first, and nothing jumps on the way or at the join.
	const cycle = FLOCK_HOLD + FLOCK_TURN, seen = [];
	let before = flockStage(0);
	assert.deepEqual([before.from, before.mixing], [0, 0], 'it begins scattered');
	for (let time = 0.01; time < cycle * FLOCK_SHAPES.length * 2 + 1; time += 0.01) {
		const now = flockStage(time);
		if (now.from !== before.from) { assert.equal(now.from, before.to); assert.ok(before.mixing > 0.99 && now.mixing === 0); seen.push(now.from); }
		else assert.ok(Math.abs(now.mixing - before.mixing) < 0.006);
		assert.ok(Math.abs(now.zoom - before.zoom) < 0.01 && Math.abs(now.size - before.size) < 0.01 && Math.abs(now.light - before.light) < 0.01);
		assert.equal(now.to, (now.from + 1) % FLOCK_SHAPES.length);
		before = now;
	}
	assert.deepEqual(seen.slice(0, FLOCK_SHAPES.length + 1), [1, 2, 3, 4, 5, 0, 1]);
	assert.equal(flockStage(-5).from, 0, 'a clock that runs behind');
	// The mark is 9 wide: it has to fit a tall tile as well as a wide one.
	for (const ratio of [9 / 16, 3 / 4, 1, 16 / 9]) assert.ok(flockDistance(ratio, FLOCK_SHAPES[2].zoom) * Math.tan(0.42) * ratio > 4.6, String(ratio));
});

test('the percentage is an estimate that only rises and waits below 100 for the picture', () => {
	let before = 0;
	for (let second = 0; second <= 600; second += 0.25) {
		const now = estimatePercent(second, 18);
		assert.ok(now >= before && now <= 99 && Number.isInteger(now));
		before = now;
	}
	assert.equal(estimatePercent(0, 18), 0);
	assert.ok(estimatePercent(9, 18) > 60 && estimatePercent(9, 18) < 72, 'fast at first');
	assert.ok(estimatePercent(18, 18) >= 86 && estimatePercent(18, 18) <= 90, 'slow when the usual time is up');
	assert.ok(estimatePercent(54, 18) >= 97, 'late: close to the end');
	assert.equal(estimatePercent(3600, 18), 99, 'and never there by itself');
	assert.equal(estimatePercent(5, 0), 0);

	const job = (extra = {}) => ({ id: 'job_p', state: 'generating', kind: 'generate', seq: 3, model: 'doubao-seedream-5-0-flash', expectedSize: { width: 1776, height: 2368 }, timings: { createdAt: 1_000_000, startedAt: 1_001_000 }, ...extra });
	assert.equal(progressClass(job()), 'doubao-seedream-5-0-flash|large|generate');
	assert.equal(expectedSeconds(job(), {}), 18);
	assert.equal(expectedSeconds(job({ model: 'doubao-seedream-5-0-pro', expectedSize: { width: 1024, height: 1024 } }), {}), 20);
	assert.equal(expectedSeconds(job({ model: 'other', expectedSize: null }), {}), 22);
	// One picture seen moves the estimate a third of the way, three all the way: the middle one of them.
	assert.equal(expectedSeconds(job(), { [progressClass(job())]: [30] }), 22);
	assert.equal(expectedSeconds(job(), { [progressClass(job())]: [30, 26, 90] }), 30);
	assert.equal(expectedSeconds(job(), { [progressClass(job())]: 'broken' }), 18);

	// Waiting its turn: nothing. Then by this device's clock, whatever the service's says.
	assert.equal(jobPercent(job({ state: 'queued', timings: { createdAt: 9e12 } }), 5_000_000), 0);
	const running = job({ timings: { createdAt: 9e12, startedAt: 9e12 } });
	assert.equal(jobPercent(running, 5_000_000), 0);
	const half = jobPercent(running, 5_009_000);
	assert.ok(half > 60 && half < 72, String(half));
	assert.equal(jobPercent(running, 5_004_000), half, 'a clock set back does not take anything away');
	assert.equal(jobPercent(job({ state: 'queued', timings: { createdAt: 9e12 } }), 5_010_000), half, 'nor an old answer from the service');
	assert.equal(lastPercent('job_p'), half);
	assert.equal(jobPercent(running, 9_000_000), 99);
	// Found already running, as after a restart: it goes on from the service's start, not from nothing.
	const found = job({ id: 'job_q', timings: { createdAt: 4_000_000, startedAt: 4_000_000 } });
	assert.ok(jobPercent(found, 4_018_000) >= 86);
	jobEnded({ ...found, state: 'failed' });
	assert.equal(lastPercent('job_q'), 0);
	assert.equal(lastPercent(null), 0);
});
