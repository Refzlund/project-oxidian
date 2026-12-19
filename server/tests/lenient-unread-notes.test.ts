import { describe, expect, test } from 'bun:test';
import { FACTS_READER } from '@oxidian/metadata';
import { textOf, Y } from '@oxidian/notes';
import { toBase64, type Principal, type SubscriptionSpec } from '@oxidian/protocol';
import { factsCurrent } from '../src/core/filter-vault';
import type { SubscriptionAnswer } from '../src/core/subscriptions';
import { callCore } from '../src/core/rpc';
import { VaultCore } from '../src/core/vault';
import { bunSql } from '../src/local/bun-sql';

/**
 * A note whose facts the server can't trust, at the server core: one it couldn't read at all (a tag too long to
 * read), and one an older facts reader read. A lenient subscription still matches it by its path, lists the
 * leaves it couldn't answer in `skipped` and counts such notes in `unread`; a strict one leaves it out, as before.
 */

type Sql = ReturnType<typeof bunSql>;

/** A vault with Arthur in it, its database (what these tests reach past the core's own calls), and live notes. */
function vault() {
	const sql = bunSql();
	const core = new VaultCore(sql, { conns: () => [], now: () => 1_000_000, noteLogMs: 0 });
	const joined = callCore(core, 'setup', ['Arthur', 'Laptop', 'AAAA', 'home']) as { ok: true; value: { personId: string; deviceId: string } };
	const p: Principal = { vault: 'home', person: joined.value.personId, device: joined.value.deviceId };
	const docs = new Map<string, Y.Doc>();
	/** The update that sets the note at `path` to `text` (its document made on first use). */
	const update = (path: string, text: string) => {
		const doc = docs.get(path) ?? new Y.Doc();
		docs.set(path, doc);
		const before = Y.encodeStateVector(doc);
		const t = textOf(doc);
		t.delete(0, t.length);
		t.insert(0, text);
		return toBase64(Y.encodeStateAsUpdate(doc, before));
	};
	/** Makes the notes, each `[path, text]`, failing the test on any refusal. */
	const commit = (notes: [string, string][]) =>
		expect(core.commit(p, notes.map(([path, text]) => ({ op: 'note' as const, path, update: update(path, text), mtime: 1 }))).filter((r) => !r.ok)).toEqual([]);
	/** A live edit to the note at `path`, as one request: its text becomes `text`. */
	const edit = (path: string, text: string) => core.noteUpdate(p, fileIdOf(sql, path), update(path, text));
	return { core, sql, p, commit, edit };
}

const fileIdOf = (sql: Sql, path: string) => sql.all<{ file_id: string }>('SELECT file_id FROM files WHERE path = ?', path)[0].file_id;

/** The facts the server keeps for a path, parsed. */
const keptFacts = (sql: Sql, path: string) => JSON.parse(sql.all<{ facts: string }>('SELECT facts FROM files WHERE path = ?', path)[0].facts) as Record<string, unknown>;

const byPath = (a: SubscriptionAnswer) => Object.fromEntries(a.items.map((i) => [i.path, i.props]));

const HUGE_TAG = '#' + 'a'.repeat(5000);
const LOST = `---\nStart: 2026-12-20\nTitle: Lost\n---\n${HUGE_TAG}\n`;

describe("a note the server couldn't read", () => {
	/** Two notes in one folder, one of them unreadable; and the premise that the server really couldn't read it. */
	function twoNotes() {
		const v = vault();
		v.commit([
			['Events/Read.md', '---\nStart: 2026-12-20\nTitle: Read\n---\n'],
			['Events/Lost.md', LOST]
		]);
		const lost = keptFacts(v.sql, 'Events/Lost.md');
		expect(lost).toMatchObject({ error: 'unknown' });
		expect(lost).not.toHaveProperty('properties');
		expect(keptFacts(v.sql, 'Events/Read.md')).toMatchObject({ properties: { Start: '2026-12-20', Title: 'Read' } });
		return v;
	}
	const sub = (id: string, filter: SubscriptionSpec['filter'], more: Partial<SubscriptionSpec> = {}): SubscriptionSpec => ({ id, filter, lenient: true, ...more });

	test('a lenient filter by its path alone answers it, with nothing skipped, and counts it', () => {
		const { core, p } = twoNotes();
		const a = core.subscribe(p, sub('path', 'file.inFolder("Events")'));
		expect(a.items.map((i) => i.path).sort()).toEqual(['Events/Lost.md', 'Events/Read.md']);
		expect(a.skipped).toEqual([]);
		expect(a.unread).toBe(1);
		const elsewhere = core.subscribe(p, sub('elsewhere', 'file.inFolder("Elsewhere")'));
		expect(elsewhere.items).toEqual([]);
		expect(elsewhere.unread).toBe(0);
	});

	test('a leaf reading its properties is unsure: the note is in, and the leaf skipped', () => {
		const { core, p } = twoNotes();
		const a = core.subscribe(p, sub('start', { and: ['file.inFolder("Events")', 'note.Start == "2026-12-21"'] }));
		expect(a.items.map((i) => i.path)).toEqual(['Events/Lost.md']);
		expect(a.skipped).toEqual(['note.Start == "2026-12-21"']);
		expect(a.unread).toBe(1);
		// Obsidian stops at the first part for a file outside the folder: nothing unsure there.
		const b = core.subscribe(p, sub('outside', { and: ['file.inFolder("Elsewhere")', 'note.Start == "2026-12-21"'] }));
		expect(b.items).toEqual([]);
		expect(b.skipped).toEqual([]);
	});

	test('its properties are none, never named in skipped; the read note keeps its own', () => {
		const { core, p } = twoNotes();
		const a = core.subscribe(p, sub('props', 'file.inFolder("Events")', { props: ['Title', 'Start'] }));
		expect(byPath(a)).toEqual({ 'Events/Read.md': { Title: 'Read', Start: '2026-12-20' }, 'Events/Lost.md': {} });
		expect(a.skipped).toEqual([]);
		expect(a.unread).toBe(1);
		const read = core.subscribe(p, sub('read-only', { and: ['file.inFolder("Events")', 'file.name == "Read"'] }, { props: ['Title'] }));
		expect(byPath(read)).toEqual({ 'Events/Read.md': { Title: 'Read' } });
		expect(read.unread).toBe(0);
	});

	test('every page of an answer carries the whole answer\'s count', () => {
		const { core, p, commit } = vault();
		// Sixteen notes of 60,000 characters, sent with their text: more than one page (PAGE_BYTES).
		commit([['Pages/Lost.md', LOST], ...Array.from({ length: 16 }, (_, i): [string, string] => [`Pages/n${String(i).padStart(2, '0')}.md`, 'x'.repeat(60_000)])]);
		const first = core.subscribe(p, sub('pages', 'file.inFolder("Pages")', { text: true }));
		expect(first.items[0].path).toBe('Pages/Lost.md');
		expect(first.cursor).toBeDefined();
		const second = core.subscription(p, 'pages', first.cursor);
		// The premise: the unread note is on the first page only.
		expect(second.items.map((i) => i.path)).not.toContain('Pages/Lost.md');
		expect([first.unread, second.unread]).toEqual([1, 1]);
	});

	test('the count is worked out afresh for every answer, a changes-since one included', () => {
		const { core, p, sql } = twoNotes();
		const first = core.subscribe(p, sub('path', 'file.inFolder("Events")'));
		expect(first.unread).toBe(1);
		// Read again behind the subscriptions' back: no item changes, only the files do.
		const readable = JSON.stringify({ properties: { Title: 'Lost' }, tags: [], links: [], embeds: [], hasCode: false, reader: FACTS_READER });
		const unreadable = sql.all<{ facts: string }>('SELECT facts FROM files WHERE path = ?', 'Events/Lost.md')[0].facts;
		sql.run('UPDATE files SET facts = ? WHERE path = ?', readable, 'Events/Lost.md');
		expect(core.subscription(p, 'path').unread).toBe(0);
		const since = core.subscription(p, 'path', undefined, first.version);
		// The premise: a changes-since answer, with nothing changed.
		expect([since.since, since.items]).toEqual([first.version, []]);
		expect(since.unread).toBe(0);
		sql.run('UPDATE files SET facts = ? WHERE path = ?', unreadable, 'Events/Lost.md');
		expect(core.subscription(p, 'path').unread).toBe(1);
		expect(core.subscription(p, 'path', undefined, first.version).unread).toBe(1);
	});

	test('an edit the server can read takes the note out of the count, with its properties', () => {
		const { core, p, edit } = twoNotes();
		core.subscribe(p, sub('props', 'file.inFolder("Events")', { props: ['Title'] }));
		edit('Events/Lost.md', '---\nStart: 2026-12-20\nTitle: Found\n---\n#short\n');
		const a = core.subscription(p, 'props');
		expect(byPath(a)).toEqual({ 'Events/Read.md': { Title: 'Read' }, 'Events/Lost.md': { Title: 'Found' } });
		expect(a.unread).toBe(0);
	});

	test('a limited answer counts the notes it shows', () => {
		const { core, p } = twoNotes();
		const shown = (desc: boolean) => core.subscribe(p, sub('first', 'file.inFolder("Events")', { sort: { prop: 'file.path', desc }, limit: 1 }));
		const lostFirst = shown(false);
		expect([lostFirst.items.map((i) => i.path), lostFirst.unread]).toEqual([['Events/Lost.md'], 1]);
		const readFirst = shown(true);
		expect([readFirst.items.map((i) => i.path), readFirst.unread]).toEqual([['Events/Read.md'], 0]);
	});

	test('a strict subscription leaves it out, as before, and counts nothing', () => {
		const { core, p } = twoNotes();
		const a = core.subscribe(p, { id: 'strict', filter: 'file.inFolder("Events")' });
		expect(a.items.map((i) => i.path)).toEqual(['Events/Read.md']);
		expect(a.skipped).toBeUndefined();
		expect(a.unread).toBeUndefined();
	});
});

test("a property is read by its name as written first, as Obsidian reads it, then in any letter case", () => {
	const { core, p, commit } = vault();
	commit([['Events/Both.md', '---\ntitle: lower\nTitle: Upper\n---\n']]);
	const a = core.subscribe(p, { id: 'both', filter: 'file.inFolder("Events")', props: ['Title', 'TITLE', 'title'] });
	expect(a.items[0].props).toEqual({ Title: 'Upper', TITLE: 'lower', title: 'lower' });
});

describe('facts read by another facts reader', () => {
	test('are current only when stamped with this reader', () => {
		expect(factsCurrent({ reader: FACTS_READER, properties: {} })).toBe(true);
		expect(factsCurrent({ properties: {} })).toBe(false);
		expect(factsCurrent({ reader: FACTS_READER - 1, properties: {} })).toBe(false);
		expect(factsCurrent({ reader: FACTS_READER + 1, properties: {} })).toBe(false);
		expect(factsCurrent({ reader: String(FACTS_READER), properties: {} })).toBe(false);
		expect(factsCurrent(null)).toBe(false);
		expect(factsCurrent(undefined)).toBe(false);
	});

	/** A note's facts stamped by hand: this reader's, another's, or none. */
	function staleNote(reader: number | null) {
		const v = vault();
		v.commit([['Events/Old.md', '---\nStart: 2026-12-20\nTitle: Old\n---\n']]);
		const stamp = reader === null ? "json_remove(facts, '$.reader')" : `json_set(facts, '$.reader', ${reader})`;
		v.sql.run(`UPDATE files SET facts = ${stamp} WHERE path = ?`, 'Events/Old.md');
		expect(keptFacts(v.sql, 'Events/Old.md')).toMatchObject({ properties: { Start: '2026-12-20', Title: 'Old' } });
		return v;
	}
	const leaf = 'note.Start == "2026-12-21"';
	const spec: SubscriptionSpec = { id: 'old', filter: { and: ['file.inFolder("Events")', leaf] }, lenient: true, props: ['Title'] };

	test("this reader's facts are answered as read", () => {
		const { core, p } = staleNote(FACTS_READER);
		const a = core.subscribe(p, spec);
		expect([a.items, a.skipped, a.unread]).toEqual([[], [], 0]);
	});

	test("an older reader's, or facts with no reader, are unsure: the note is in, with what was read, and counted", () => {
		for (const reader of [null, FACTS_READER - 1]) {
			const { core, p } = staleNote(reader);
			const a = core.subscribe(p, spec);
			expect({ reader, items: byPath(a), skipped: a.skipped, unread: a.unread }).toEqual({ reader, items: { 'Events/Old.md': { Title: 'Old' } }, skipped: [leaf], unread: 1 });
		}
	});
});
