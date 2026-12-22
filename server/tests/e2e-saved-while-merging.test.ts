import { afterEach, expect, test } from 'bun:test';
import { offline, online, type TestDevice, type World } from './harness';
import { canvas, cardsOf, copies, sharing as share, told, type WatchedNet } from './saved-meanwhile';

/**
 * A canvas (or another text file kept whole) both people changed is merged line by line, which first fetches the other
 * one's version. Until 0.8.0 the file here was read before that request, so a save made during it was written over.
 */
let world: World;
let arthur: TestDevice;
let basia: TestDevice;
let net: WatchedNet;
afterEach(() => world?.stop());

const BOARD = 'Board.canvas';
const CARDS = { a: 'one', b: 'two', c: 'three', d: 'four', e: 'five' };

/** Both have the canvas; he changed card a and she card c while she was offline, and `meanwhile` runs as his is fetched. */
async function bothChanged(meanwhile: () => Promise<void> | void): Promise<void> {
	({ world, arthur, basia, net } = await share(BOARD, canvas(CARDS)));
	await offline(basia);
	arthur.fs.put(BOARD, canvas({ ...CARDS, a: 'his' }));
	await world.settle();
	basia.fs.put(BOARD, canvas({ ...CARDS, c: 'hers' }));
	let done = false;
	net.watch(async () => {
		if (!done) await meanwhile();
		done = true;
	});
	await online(basia);
	await world.settle();
	expect(done).toBe(true);
}

test('a card she changes while his version is fetched for the merge is in it', async () => {
	await bothChanged(() => basia.fs.put(BOARD, canvas({ ...CARDS, c: 'hers', e: 'hers just now' })));
	for (const d of [arthur, basia]) {
		expect(cardsOf(d, BOARD)).toEqual({ ...CARDS, a: 'his', c: 'hers', e: 'hers just now' });
		expect(copies(d)).toEqual([]);
	}
});

test('saved each time his version is fetched: it is fetched once, however slow the network', async () => {
	let n = 0;
	await bothChanged(() => {
		const save = () => (n < 20 ? basia.fs.put(BOARD, canvas({ ...CARDS, c: 'hers', e: `hers ${n++}` })) : undefined);
		net.watch(save);
		save();
	});
	expect(n).toBe(1);
	for (const d of [arthur, basia]) expect(cardsOf(d, BOARD)).toEqual({ ...CARDS, a: 'his', c: 'hers', e: 'hers 0' });
});

test('the card he changed, changed by her while his version is fetched: both are kept, and she is told', async () => {
	await bothChanged(() => basia.fs.put(BOARD, canvas({ ...CARDS, a: 'hers just now', c: 'hers' })));
	for (const d of [arthur, basia]) {
		expect(copies(d)).toHaveLength(1);
		expect([cardsOf(d, BOARD).a, cardsOf(d, copies(d)[0]).a].sort()).toEqual(['hers just now', 'his']);
	}
	expect(told(basia)).toEqual([{ path: BOARD, copy: copies(basia)[0] }]);
});

test('a card she changes as her last save is on its way up, and he another: the merge keeps hers', async () => {
	({ world, arthur, basia, net } = await share(BOARD, canvas(CARDS)));
	let done = false;
	net.onCommitted = async (body) => {
		if (done || !body.includes(`"path":"${BOARD}"`)) return;
		done = true;
		// Her first save is on the server; her device hasn't heard so yet. She saves again, and he saves on top of the first.
		basia.fs.put(BOARD, canvas({ ...CARDS, a: 'hers', c: 'hers too' }));
		await arthur.engine.syncNow();
		arthur.fs.put(BOARD, canvas({ ...CARDS, a: 'hers', e: 'his' }));
		await arthur.engine.syncNow();
	};
	basia.fs.put(BOARD, canvas({ ...CARDS, a: 'hers' }));
	await world.settle();
	expect(done).toBe(true);
	for (const d of [arthur, basia]) {
		expect(cardsOf(d, BOARD)).toEqual({ ...CARDS, a: 'hers', c: 'hers too', e: 'his' });
		expect(copies(d)).toEqual([]);
	}
});

test('a card she changes just as his version is in place, before it is noted: hers is not lost in the merge after', async () => {
	({ world, arthur, basia, net } = await share(BOARD, canvas(CARDS)));
	const write = basia.fs.write.bind(basia.fs);
	let landed = false;
	basia.fs.write = async (path, ...rest) => {
		const at = await write(path, ...rest);
		if (landed || path !== BOARD) return at;
		landed = true;
		basia.fs.put(BOARD, canvas({ ...CARDS, a: 'his', c: 'hers' }));
		return at;
	};
	// He saves once more before hers goes up.
	net.onCommit = async (body) => {
		if (!body.includes(`"path":"${BOARD}"`)) return;
		net.onCommit = null;
		arthur.fs.put(BOARD, canvas({ ...CARDS, a: 'his', e: 'his too' }));
		await arthur.engine.syncNow();
	};
	arthur.fs.put(BOARD, canvas({ ...CARDS, a: 'his' }));
	await world.settle(6);
	expect([landed, net.onCommit === null]).toEqual([true, true]);
	for (const d of [arthur, basia]) {
		const kept = [BOARD, ...copies(d)].map((p) => cardsOf(d, p));
		expect(kept.some((cards) => cards.c === 'hers')).toBe(true);
		expect(kept.some((cards) => cards.e === 'his too')).toBe(true);
	}
});

test('the file deleted while his version is fetched: his comes back, as the newer', async () => {
	await bothChanged(() => basia.fs.remove(BOARD, true));
	for (const d of [arthur, basia]) {
		expect(cardsOf(d, BOARD)).toEqual({ ...CARDS, a: 'his' });
		expect(copies(d)).toEqual([]);
	}
	expect(basia.events.filter((e) => e.type === 'error')).toEqual([]);
});
