import { describe, expect, test } from 'bun:test';
import { AHEAD_MS } from './ahead';
import { Pace } from './pace';

/** One that sees a line, by what the test says of it, and the server's list that came right before. */
function onALine(list = { bytes: 0, ms: 1 }) {
	let now = 0;
	let received = 0;
	const pace = new Pace(
		() => now,
		() => received,
		list
	);
	/** So many bytes come in so long. */
	const come = (bytes: number, ms: number) => void ((received += bytes), (now += ms));
	/** A round of one request. @returns what may be on its way after it */
	const round = (bytes: number, ms: number, hasCome = true) => {
		pace.begins(bytes);
		come(bytes, ms);
		pace.ended(hasCome);
		return pace.room;
	};
	return { pace, come, round };
}

describe('how much may be on its way at once', () => {
	test('nothing beside the first file, then what comes in twice the time in which files came so far', () => {
		const { pace, round } = onALine();
		expect(pace.room).toBe(0);
		pace.begins(100);
		expect(pace.room).toBeLessThan(0);
		pace.ended(false);
		// 100 bytes in 200 ms: as many again as come in 400. Those come quicker, as most of that time was the wait for an answer.
		expect(round(100, 200)).toBe(200);
		expect(round(200, 200)).toBe(800);
		expect(round(800, 200)).toBe(4800);
	});

	test('it’s two seconds at most, or a quarter of that time', () => {
		const { round } = onALine();
		expect([round(1000, 900), round(1000, 1000), round(1000, 1000)]).toEqual([2000, 2222, 2222]);
		// One that took too long says that the line is slower: ten seconds went by, and twelve.
		expect([round(5000, 5000), round(2000, 2100), round(2000, 2000)]).toEqual([2000, 2380, 3000]);
	});

	test('what is brought takes no longer than a quarter of the time that it may wait here, however long it went on: what asks for itself may', () => {
		const { pace, round } = onALine();
		round(1000, 1000);
		expect([round(39_000, 39_000), pace.roomAhead]).toEqual([10_000, 10_000]);
		expect([round(80_000, 80_000), pace.roomAhead]).toEqual([30_000, AHEAD_MS / 4]);
		pace.begins(5000);
		expect([pace.room, pace.roomAhead, pace.mostAhead]).toEqual([25_000, 10_000, 15_000]);
	});

	test('where even the quickest answer takes long, it’s three times that, but no more than half of that time', () => {
		const most = (...rounds: number[]) => {
			const { pace, round } = onALine();
			for (const ms of rounds) round(ms, ms);
			return pace.mostAhead;
		};
		expect([most(5000, 200_000), most(9000, 200_000), most(200_000, 9000)]).toEqual([15_000, 27_000, 27_000]);
		expect([most(11_000, 200_000), most(200_000)]).toEqual([AHEAD_MS / 2, AHEAD_MS / 2]);
	});

	test('the server’s list says how quick the line is, by an eighth of its letters, but not that anything came', () => {
		const list = { bytes: 80_000, ms: 1000 };
		const { pace, round } = onALine(list);
		expect(pace.room).toBe(0);
		// (A small file is mostly the wait for its answer.)
		expect(round(100, 200)).toBe(10 * 400);
		// One that took more than twice as long as the list shows that it's slower.
		expect(onALine(list).round(100, 2000)).toBe(10 * 2000);
		expect(onALine(list).round(2001, 2001)).toBe(2000);
	});

	test('a small round says nothing against what a larger one had shown, one that took too long does', () => {
		const { round } = onALine();
		expect(round(1_000_000, 1000)).toBe(2_000_000);
		expect(round(10, 2000)).toBe(2_000_000);
		expect(round(500_000, 2001)).toBe(Math.floor((500_000 / 2001) * 2000));
	});

	test('what didn’t come says nothing at all', () => {
		const { round } = onALine();
		expect(round(1000, 500)).toBe(2000);
		expect(round(0, 60_000, false)).toBe(2000);
		expect(round(0, 60_000)).toBe(2000);
		expect(round(1_000_000, 10, false)).toBe(2000);
	});

	test('all that is asked for before the first of it is through is one round, which takes from the room until the last is', () => {
		const { pace, come, round } = onALine();
		expect(round(1000, 1000)).toBe(2000);
		pace.begins(500);
		pace.begins(300);
		expect(pace.room).toBe(1200);
		come(500, 100);
		expect(pace.ended(true)).toBe(null);
		expect(pace.room).toBe(1200);
		pace.begins(0);
		come(400, 100);
		expect(pace.ended(false)).toBe(null);
		expect(pace.room).toBe(1200);
		come(300, 300);
		expect(pace.ended(false)).toBe(1200);
		// It came in half a second, and one of them did come.
		expect(pace.room).toBe((1200 / 500) * 2000);
		// Of how much nobody knows, nothing goes beside it.
		pace.begins(Infinity);
		expect(pace.room).toBe(-Infinity);
	});

	test('by a clock that goes on in steps, a round takes a moment at least. It’s whole bytes, as a server is asked for so many', () => {
		expect(onALine().round(1000, 0)).toBe(2000);
		expect(onALine().round(0, 0)).toBe(0);
		expect(onALine().round(1000, 1300)).toBe(1538);
	});
});
