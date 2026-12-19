import { describe, expect, test } from 'bun:test';
import { FACTS_READER } from '@oxidian/metadata';
import { textOf, Y } from '@oxidian/notes';
import { toBase64, type CommitOp, type Principal, type SubscriptionSpec } from '@oxidian/protocol';
import { factsCurrent, STAMPED_FACTS } from '../src/core/filter-vault';
import type { SubscriptionAnswer } from '../src/core/subscriptions';
import { callCore } from '../src/core/rpc';
import { VaultCore } from '../src/core/vault';
import { bunSql } from '../src/local/bun-sql';

/**
 * A note whose facts the server can't trust, at the server core: one it couldn't read at all (a tag too long to
 * read), and one an older facts reader read. A lenient subscription still matches it by its path and lists what
 * it couldn't answer; a strict one leaves it out, as before.
 */

type Sql = ReturnType<typeof bunSql>;

/** A vault with Arthur in it, and its database (what these tests reach past the core's own calls). */
function vault(): { core: VaultCore; p: Principal; sql: Sql } {
	const sql = bunSql();
	const core = new VaultCore(sql, { conns: () => [], now: () => 1_000_000, noteLogMs: 0 });
	const joined = callCore(core, 'setup', ['Arthur', 'Laptop', 'AAAA', 'home']) as { ok: true; value: { personId: string; deviceId: string } };
	return { core, sql, p: { vault: 'home', person: joined.value.personId, device: joined.value.deviceId } };
}

/** The op that makes a live note with `text`. */
function noteOp(path: string, text: string): CommitOp {
	const doc = new Y.Doc();
	textOf(doc).insert(0, text);
	return { op: 'note', path, update: toBase64(Y.encodeStateAsUpdate(doc)), mtime: 1 };
}

/** Makes the notes, each `[path, text]`, failing the test on any refusal. */
function commit(core: VaultCore, p: Principal, notes: [string, string][]): void {
	expect(core.commit(p, notes.map(([path, text]) => noteOp(path, text))).filter((r) => !r.ok)).toEqual([]);
}

/** The facts the server keeps for a path, parsed. */
const keptFacts = (sql: Sql, path: string) => JSON.parse(sql.all<{ facts: string }>('SELECT facts FROM files WHERE path = ?', path)[0].facts) as Record<string, unknown>;

const byPath = (a: SubscriptionAnswer) => Object.fromEntries(a.items.map((i) => [i.path, i.props]));

const HUGE_TAG = '#' + 'a'.repeat(5000);

describe("a note the server couldn't read", () => {
	/** Two notes in one folder, one of them unreadable; and the premise that the server really couldn't read it. */
	function twoNotes() {
		const v = vault();
		commit(v.core, v.p, [
			['Events/Read.md', '---\nStart: 2026-12-20\nTitle: Read\n---\n'],
			['Events/Lost.md', `---\nStart: 2026-12-20\nTitle: Lost\n---\n${HUGE_TAG}\n`]
		]);
		const lost = keptFacts(v.sql, 'Events/Lost.md');
		expect(lost).toMatchObject({ error: 'unknown' });
		expect(lost).not.toHaveProperty('properties');
		expect(keptFacts(v.sql, 'Events/Read.md')).toMatchObject({ properties: { Start: '2026-12-20', Title: 'Read' } });
		return v;
	}
	const sub = (id: string, filter: SubscriptionSpec['filter'], more: Partial<SubscriptionSpec> = {}): SubscriptionSpec => ({ id, filter, lenient: true, ...more });

	test('a lenient filter by its path alone answers it, with nothing skipped', () => {
		const { core, p } = twoNotes();
		const a = core.subscribe(p, sub('path', 'file.inFolder("Events")'));
		expect(a.items.map((i) => i.path).sort()).toEqual(['Events/Lost.md', 'Events/Read.md']);
		expect(a.skipped).toEqual([]);
		expect(core.subscribe(p, sub('elsewhere', 'file.inFolder("Elsewhere")')).items).toEqual([]);
	});

	test('a leaf reading its properties is unsure: the note is in, and the leaf skipped', () => {
		const { core, p } = twoNotes();
		const a = core.subscribe(p, sub('start', { and: ['file.inFolder("Events")', 'note.Start == "2026-12-21"'] }));
		expect(a.items.map((i) => i.path)).toEqual(['Events/Lost.md']);
		expect(a.skipped).toEqual(['note.Start == "2026-12-21"']);
		// Obsidian stops at the first part for a file outside the folder: nothing unsure there.
		const b = core.subscribe(p, sub('outside', { and: ['file.inFolder("Elsewhere")', 'note.Start == "2026-12-21"'] }));
		expect(b.items).toEqual([]);
		expect(b.skipped).toEqual([]);
	});

	test('its properties are none, and named in skipped; the read note keeps its own', () => {
		const { core, p } = twoNotes();
		const a = core.subscribe(p, sub('props', 'file.inFolder("Events")', { props: ['Title', 'Start'] }));
		expect(byPath(a)).toEqual({ 'Events/Read.md': { Title: 'Read', Start: '2026-12-20' }, 'Events/Lost.md': {} });
		expect(a.skipped).toEqual(['Title', 'Start']);
		// Only a note that couldn't be read names them: the read one alone names nothing.
		const read = core.subscribe(p, sub('read-only', { and: ['file.inFolder("Events")', 'file.name == "Read"'] }, { props: ['Title'] }));
		expect(byPath(read)).toEqual({ 'Events/Read.md': { Title: 'Read' } });
		expect(read.skipped).toEqual([]);
	});

	test('a strict subscription leaves it out, as before', () => {
		const { core, p } = twoNotes();
		const a = core.subscribe(p, { id: 'strict', filter: 'file.inFolder("Events")' });
		expect(a.items.map((i) => i.path)).toEqual(['Events/Read.md']);
		expect(a.skipped).toBeUndefined();
	});
});

test("a property is read by its name as written first, as Obsidian reads it, then in any letter case", () => {
	const { core, p } = vault();
	commit(core, p, [['Events/Both.md', '---\ntitle: lower\nTitle: Upper\n---\n']]);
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

	/**
	 * A note's facts stamped by hand: this reader's, another's, or none. Live once STAMPED_FACTS is true (until then
	 * a stale note's facts read as current, and these are skipped rather than passing).
	 */
	function staleNote(reader: number | null) {
		const v = vault();
		commit(v.core, v.p, [['Events/Old.md', '---\nStart: 2026-12-20\nTitle: Old\n---\n']]);
		const stamp = reader === null ? "json_remove(facts, '$.reader')" : `json_set(facts, '$.reader', ${reader})`;
		v.sql.run(`UPDATE files SET facts = ${stamp} WHERE path = ?`, 'Events/Old.md');
		expect(keptFacts(v.sql, 'Events/Old.md')).toMatchObject({ properties: { Start: '2026-12-20', Title: 'Old' } });
		return v;
	}
	const leaf = 'note.Start == "2026-12-21"';
	const spec: SubscriptionSpec = { id: 'old', filter: { and: ['file.inFolder("Events")', leaf] }, lenient: true, props: ['Title'] };

	test.skipIf(!STAMPED_FACTS)("this reader's facts are answered as read", () => {
		const { core, p } = staleNote(FACTS_READER);
		const a = core.subscribe(p, spec);
		expect(a.items).toEqual([]);
		expect(a.skipped).toEqual([]);
	});

	test.skipIf(!STAMPED_FACTS)("an older reader's, or facts with no reader, are unsure: the note is in, and they're skipped", () => {
		for (const reader of [null, FACTS_READER - 1]) {
			const { core, p } = staleNote(reader);
			const a = core.subscribe(p, spec);
			expect({ reader, items: byPath(a), skipped: a.skipped }).toEqual({ reader, items: { 'Events/Old.md': { Title: 'Old' } }, skipped: [leaf, 'Title'] });
		}
	});
});
