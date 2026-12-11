import { expect, test } from 'bun:test';
import { textOf, Y } from '@oxidian/notes';
import { toBase64, type CommitOp, type Principal } from '@oxidian/protocol';
import { callCore } from '../src/core/rpc';
import { VaultCore, WAKE_GAP_MS } from '../src/core/vault';
import { bunSql } from '../src/local/bun-sql';

/**
 * How often a phone is woken through the push relay while its subscriptions change: at once for the first change,
 * and a burst after that is one more wake when the gap ends. The gap is what a change made right after another
 * waits, so it is kept short; the relay allows 10 wakes a minute per device (`DEVICE_LIMIT` in
 * relay/wrangler.jsonc), and the gap must not let more through.
 */

const CAL = { id: 'cal', filter: 'file.inFolder("Calendar") && note.Start', props: ['Start'] };

/** A vault whose one device has a push token and a calendar subscription; `wakes` records when it was woken. */
function phone() {
	let clock = 1_000_000;
	const wakes: number[] = [];
	const core = new VaultCore(bunSql(), { conns: () => [], now: () => clock, noteLogMs: 0, push: () => void wakes.push(clock) });
	const joined = callCore(core, 'setup', ['Arthur', 'Phone', 'AAAA', 'home']) as { ok: true; value: { personId: string; deviceId: string } };
	const p: Principal = { vault: 'home', person: joined.value.personId, device: joined.value.deviceId };
	core.setPushToken(p, 'token');
	core.subscribe(p, CAL);
	let n = 0;
	return {
		wakes,
		/** @description Moves the clock to `ms` after the start, then lets the core do what is due. */
		at(ms: number) {
			clock = 1_000_000 + ms;
			core.tick();
		},
		/** @description A new calendar event, as one request: one change to the subscription. */
		addEvent() {
			const doc = new Y.Doc();
			textOf(doc).insert(0, '---\nStart: 2026-12-12\n---\n');
			const op: CommitOp = { op: 'note', path: `Calendar/e${n++}.md`, update: toBase64(Y.encodeStateAsUpdate(doc)), mtime: 1 };
			expect(core.commit(p, [op]).filter((r) => !r.ok)).toEqual([]);
		}
	};
}

test('a change wakes the phone at once', () => {
	const t = phone();
	t.at(0);
	t.addEvent();
	expect(t.wakes).toEqual([1_000_000]);
});

test('a change right after another waits only for the gap, and a burst is one wake', () => {
	const t = phone();
	t.at(0);
	t.addEvent();
	for (const ms of [1_000, 2_000, 3_000]) {
		t.at(ms);
		t.addEvent();
	}
	t.at(WAKE_GAP_MS - 1);
	expect(t.wakes).toHaveLength(1);
	t.at(WAKE_GAP_MS);
	expect(t.wakes).toEqual([1_000_000, 1_000_000 + WAKE_GAP_MS]);
});

test('the gap is short enough to feel live, and never lets more than the relay allows through', () => {
	// Moving an event back and forth waits at most this long for the second wake.
	expect(WAKE_GAP_MS).toBeLessThanOrEqual(6_000);
	// The relay refuses an 11th wake of a device within a minute.
	expect(Math.ceil(60_000 / WAKE_GAP_MS)).toBeLessThanOrEqual(10);
});
