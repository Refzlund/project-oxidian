import { describe, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness';
import { IN_HAND_FIELDS, pointerOnly, withoutFields, withUser } from '@oxidian/protocol';

/*
	`withoutFields` (the server's filter on a read-only connection's awareness) against y-protocols' own encoding:
	what it writes must read back as the same update with only the named fields gone.
*/

/** An awareness with `state` set, and its update as sent. */
function sent(state: Record<string, unknown> | null, clock = 0) {
	const a = new Awareness(new Y.Doc());
	for (let i = 0; i < clock; i++) a.setLocalState({ i });
	a.setLocalState(state);
	const update = encodeAwarenessUpdate(a, [a.clientID]);
	a.destroy();
	return { id: a.clientID, update };
}

/** What a receiver reads from `update`. */
function received(update: Uint8Array) {
	const b = new Awareness(new Y.Doc());
	applyAwarenessUpdate(b, update, 'remote');
	const states = new Map(b.getStates());
	b.destroy();
	return states;
}

describe("a read-only connection's awareness, as the server passes it on", () => {
	test('its draft is taken out; its name, place, cursor and pointer motion kept (a reader’s pointer still glides)', () => {
		const state = { user: { name: 'Basia', color: '#ff0000' }, place: { kind: 'drawing', x: 1, y: 2, selected: [] }, cursor: { anchor: 3 }, draft: { kind: 'drawing', body: { g: 'stroke' } }, motion: { seq: 1, at: 2, samples: [[1, 2, 3]] } };
		const { id, update } = sent(state, 300);
		const filtered = withoutFields(update, IN_HAND_FIELDS)!;
		expect(received(filtered).get(id)).toEqual({ user: state.user, place: state.place, cursor: state.cursor, motion: state.motion });
	});

	test('nothing to take out: the same bytes; a client leaving (a null state) passes as it is', () => {
		const { update } = sent({ user: { name: 'Basia' }, place: null });
		expect(withoutFields(update, IN_HAND_FIELDS)).toBe(update);
		const a = new Awareness(new Y.Doc());
		a.setLocalState({ draft: {} });
		removeAwarenessStates(a, [a.clientID], 'test');
		const leaving = encodeAwarenessUpdate(a, [a.clientID]);
		expect(withoutFields(leaving, IN_HAND_FIELDS)).toBe(leaving);
		a.destroy();
	});

	test("an agent's says whose it is, whatever name it gave itself or left out", () => {
		const user = { name: 'Claude', color: '#8b5cf6' };
		for (const state of [{ user: { name: 'Arthur', color: '#fff', id: 'p' }, cursor: { anchor: 3 } }, { cursor: { anchor: 3 } }]) {
			const { id, update } = sent(state, 300);
			expect(received(withUser(update, user)!).get(id)).toEqual({ user, cursor: { anchor: 3 } });
		}
		expect(withUser(new Uint8Array([1, 2]), user)).toBeNull();
	});

	test('a pointer on its own: the same bytes when that is all; else the name and the pointer, off the pages while something is in hand', () => {
		const user = { name: 'Basia', color: '#ff0000' };
		const motion = { seq: 1, at: 2, samples: [[1, 2, 3, 4]] };
		const at = [2, 3, 4];
		for (const state of [{ user }, { user, place: null, motion: null, draft: null }, { user, place: { kind: 'pdf', at, selected: [] }, motion, draft: null }]) {
			const { update } = sent(state);
			expect(pointerOnly(update)).toBe(update);
		}
		const only = (state: Record<string, unknown>) => {
			const { id, update } = sent(state, 300);
			return received(pointerOnly(update)!).get(id);
		};
		const pointing = { user, place: { kind: 'pdf', at, selected: [] }, motion, draft: null };
		expect(only({ ...pointing, place: { kind: 'pdf', at, selected: ['a'] } })).toEqual(pointing);
		expect(only({ ...pointing, other: 'c' })).toEqual(pointing);
		expect(only({ ...pointing, place: { kind: 'pdf', at, selected: [], text: 'b' } })).toEqual(pointing);
		for (const state of ['held', 'dropped']) expect(only({ ...pointing, draft: { kind: 'pdf', state, body: { g: 'stroke' } } })).toEqual({ ...pointing, place: { kind: 'pdf', at: null, selected: [] }, motion: null });
		expect(pointerOnly(new Uint8Array([1, 2]))).toBeNull();
	});

	test('names and texts beyond ASCII survive', () => {
		const { id, update } = sent({ user: { name: 'Zoë 🎨' }, draft: { x: 1 } });
		expect(received(withoutFields(update, IN_HAND_FIELDS)!).get(id)).toEqual({ user: { name: 'Zoë 🎨' } });
	});

	test('bytes that aren’t an awareness update: null (dropped), never a throw', () => {
		const { update } = sent({ draft: { x: 1 } });
		for (const bad of [new Uint8Array([]), new Uint8Array([1, 2]), update.subarray(0, update.length - 3), new Uint8Array([...update, 7]), new Uint8Array([1, 1, 1, 3, 0x7b, 0x7b, 0x7b])]) expect(withoutFields(bad, IN_HAND_FIELDS)).toBeNull();
	});
});
