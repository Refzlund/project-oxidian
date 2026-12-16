import { describe, expect, test } from 'bun:test';
import { textOf, Y } from '@oxidian/notes';
import type { Api } from './api';
import type { Connection } from './connection';
import { NoteDocs } from './live-notes';
import { MemoryStore } from './memory';
import { realClock } from './ports';

/** A note's documents with no network: `hasState` reads only what this device holds. */
function docs(store = new MemoryStore()) {
	return { store, notes: new NoteDocs(null as unknown as Api, store, null as unknown as Connection, realClock, () => {}, { name: 'd', color: '#000' }) };
}

describe('whether this device holds a note’s Yjs state', () => {
	test('nothing held, or only an empty document saved: no state', async () => {
		const { store, notes } = docs();
		expect(await notes.hasState('n1')).toBe(false);
		await store.set('doc:n1', Y.encodeStateAsUpdate(new Y.Doc()));
		expect(await notes.hasState('n1')).toBe(false);
	});

	test('a saved document with content counts without loading it; a loaded one counts once it has content', async () => {
		const saved = new Y.Doc();
		textOf(saved).insert(0, 'alpha');
		const { store, notes } = docs();
		await store.set('doc:n1', Y.encodeStateAsUpdate(saved));
		expect(await notes.hasState('n1')).toBe(true);

		const loaded = docs();
		const doc = await loaded.notes.doc('n2');
		expect(await loaded.notes.hasState('n2')).toBe(false);
		textOf(doc).insert(0, 'beta');
		expect(await loaded.notes.hasState('n2')).toBe(true);
	});

	test("a note in several segments has state when any of them does", async () => {
		const { store, notes } = docs();
		await notes.setLayout('n3', { layout: 1, keys: ['n3~1', 'n3~2'] });
		expect(await notes.hasState('n3')).toBe(false);
		const second = new Y.Doc();
		textOf(second).insert(0, 'two');
		await store.set('doc:n3~2', Y.encodeStateAsUpdate(second));
		expect(await notes.hasState('n3')).toBe(true);
	});
});
