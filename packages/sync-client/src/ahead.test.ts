import { expect, test } from 'bun:test';
import { SyncError } from '@oxidian/protocol';
import { Ahead } from './ahead';

/** Ten bytes of room, and the log's reads counted by hand. */
function ahead() {
	const log = { reads: 3 };
	const held = new Ahead<string>(10, () => log.reads);
	return { log, held, has: () => ['a', 'b', 'c'].filter((key) => held.get(key) !== undefined) };
}

test('it holds no more than it has room for: the oldest go, and what is larger than all of it is never kept', () => {
	const { held, has } = ahead();
	expect(held.put(held.round, 'a', 'A', 4)).toBe(true);
	expect(held.put(held.round, 'b', 'B', 6)).toBe(true);
	expect(has()).toEqual(['a', 'b']);
	expect(held.put(held.round, 'c', 'C', 1)).toBe(true);
	expect(has()).toEqual(['b', 'c']);
	expect(held.put(held.round, 'a', 'A', 11)).toBe(false);
	expect(has()).toEqual(['b', 'c']);
	// Dropped, and put again under the same name, each leaves its room.
	held.drop('b');
	expect(held.put(held.round, 'c', 'C', 5)).toBe(true);
	expect(held.put(held.round, 'a', 'A', 5)).toBe(true);
	expect(has()).toEqual(['a', 'c']);
});

test('once the log was read again, none of it is there any more, nor what was asked for before that and comes after', () => {
	const { log, held, has } = ahead();
	const { round } = held;
	held.put(round, 'a', 'A', 1);
	log.reads++;
	expect(has()).toEqual([]);
	expect(held.put(round, 'b', 'B', 1)).toBe(false);
	expect(held.put(held.round, 'c', 'C', 10)).toBe(true);
	expect(has()).toEqual(['c']);
});

test('let go of, it takes nothing that was on its way, and goes on with what is asked for from then on', () => {
	const { held, has } = ahead();
	const { round } = held;
	held.put(round, 'a', 'A', 1);
	held.clear();
	expect(has()).toEqual([]);
	expect(held.put(round, 'b', 'B', 1)).toBe(false);
	expect(held.put(held.round, 'c', 'C', 10)).toBe(true);
	expect(has()).toEqual(['c']);
});

test('after two questions in a row that came to nothing, or one that isn’t known there, it isn’t worth asking until all is let go of', () => {
	const { held } = ahead();
	const cutOff = new TypeError('cut off');
	held.failed(cutOff);
	expect(held.isWorthAsking).toBe(true);
	held.answered();
	held.failed(cutOff);
	expect(held.isWorthAsking).toBe(true);
	held.failed(new SyncError('server-error', 500));
	expect(held.isWorthAsking).toBe(false);
	held.clear();
	expect(held.isWorthAsking).toBe(true);
	for (const code of ['not-found', 'bad-request', 'forbidden'] as const) {
		held.failed(new SyncError(code, 400));
		expect([code, held.isWorthAsking]).toEqual([code, false]);
		held.clear();
	}
});
