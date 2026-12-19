import { expect, test } from 'bun:test';
import { textOf, Y } from '@oxidian/notes';
import { LIMITS, toBase64, type Principal, type SubscriptionSpec } from '@oxidian/protocol';
import { callCore } from '../src/core/rpc';
import { textHash } from '../src/core/text-hash';
import { VaultCore } from '../src/core/vault';
import { bunSql } from '../src/local/bun-sql';

/**
 * A note's text fingerprint (`textHash`) at the server core, with the real note log gathering
 * (`LIMITS.noteLogMs`): worked out when the note is logged, not at each live edit, and only for a text of at
 * most `textHashMax` bytes of UTF-8.
 */

type Sql = ReturnType<typeof bunSql>;
/** The core's insides these tests reach: its database and its subscriptions' limit. */
type Inside = { sql: Sql; subs: { textHashMax: number } };

/** A vault with Arthur in it, its clock (moved by the test), and one live note at `Notes/Plan.md`. */
function vault(text: string) {
	const clock = { now: 1_000_000 };
	const core = new VaultCore(bunSql(), { conns: () => [], now: () => clock.now, noteLogMs: LIMITS.noteLogMs });
	const joined = callCore(core, 'setup', ['Arthur', 'Laptop', 'AAAA', 'home']) as { ok: true; value: { personId: string; deviceId: string } };
	const p: Principal = { vault: 'home', person: joined.value.personId, device: joined.value.deviceId };
	const inside = core as unknown as Inside;
	const doc = new Y.Doc();
	/** The update that sets the note's whole text to `next`. */
	const update = (next: string) => {
		const before = Y.encodeStateVector(doc);
		const t = textOf(doc);
		t.delete(0, t.length);
		t.insert(0, next);
		return toBase64(Y.encodeStateAsUpdate(doc, before));
	};
	expect(core.commit(p, [{ op: 'note', path: 'Notes/Plan.md', update: update(text), mtime: 1 }]).filter((r) => !r.ok)).toEqual([]);
	const fileId = inside.sql.all<{ file_id: string }>('SELECT file_id FROM files WHERE path = ?', 'Notes/Plan.md')[0].file_id;
	/** A live edit, as one request: the note's text becomes `next`. */
	const edit = (next: string) => core.noteUpdate(p, fileId, update(next));
	return { core, p, clock, inside, edit };
}

const HASHED: SubscriptionSpec = { id: 'hashed', filter: 'file.inFolder("Notes")', textHash: true };
const TEXTS: SubscriptionSpec = { id: 'texts', filter: 'file.inFolder("Notes")', text: true };

test("a live edit changes a note's fingerprint when the note is logged, not before", () => {
	const { core, p, clock, edit } = vault('Plan A\n');
	expect(core.subscribe(p, HASHED).items[0].textHash).toBe(textHash('Plan A\n'));
	core.subscribe(p, TEXTS);

	// Within `noteLogMs` of the note's last log entry: the edit isn't logged yet.
	edit('Plan B\n');
	// The premise: the edit reached the subscriptions (the text sent is the new one) …
	expect(core.subscription(p, 'texts').items[0].text).toBe('Plan B\n');
	// … but the fingerprint is still the logged text's.
	expect(core.subscription(p, 'hashed').items[0].textHash).toBe(textHash('Plan A\n'));

	clock.now += LIMITS.noteLogMs;
	core.tick();
	expect(core.subscription(p, 'hashed').items[0].textHash).toBe(textHash('Plan B\n'));
});

test('an edit logged at once (the note quiet for `noteLogMs`) changes the fingerprint at once', () => {
	const { core, p, clock, edit } = vault('Plan A\n');
	core.subscribe(p, HASHED);
	clock.now += LIMITS.noteLogMs;
	edit('Plan C\n');
	expect(core.subscription(p, 'hashed').items[0].textHash).toBe(textHash('Plan C\n'));
});

test('the limit is in bytes of UTF-8, not characters', () => {
	// 1 + 8 × 3 + 2 + 4 = 31 bytes, in 12 characters (the last one a pair of them).
	const text = 'a€€€€€€€€é🎉';
	const bytes = new TextEncoder().encode(text).length;
	expect([text.length, bytes]).toEqual([12, 31]);
	const { core, p, inside } = vault(text);
	inside.subs.textHashMax = bytes;
	expect(core.subscribe(p, HASHED).items[0].textHash).toBe(textHash(text));
	inside.subs.textHashMax = bytes - 1;
	expect(core.subscribe(p, HASHED).items[0].textHash).toBeUndefined();
});
