import { expect, test } from 'bun:test';
import { textOf, Y } from '@oxidian/notes';
import { toBase64, type CommitOp, type FindNotesAnswer, type Principal } from '@oxidian/protocol';
import { callCore } from '../src/core/rpc';
import type { Sql, SqlValue } from '../src/core/sql';
import { FIND_CHUNK, FIND_PAGE, VaultCore } from '../src/core/vault';
import { bunSql } from '../src/local/bun-sql';

/**
 * Find-notes' page edges, on the vault itself: a folder whose name starts with a capital SQLite doesn't lower-case
 * (`Ø`), where a cursor read in JavaScript's lower case would skip the rest; and a full page followed only by a
 * note hidden from the caller, which must not show as `more` (that would tell them a hidden match exists). Then
 * how much a search reads from storage, and that the search's narrowing in storage never drops a real match.
 */

/** A new note at `path`, as a device commits it. */
function noteOp(path: string, text: string): CommitOp {
	const doc = new Y.Doc();
	textOf(doc).insert(0, text);
	const op: CommitOp = { op: 'note', path, update: toBase64(Y.encodeStateAsUpdate(doc)), mtime: 1 };
	doc.destroy();
	return op;
}

/** Every page of a search, following `next`. */
function allPages(core: VaultCore, p: Principal, q: string): { pages: FindNotesAnswer[]; paths: string[] } {
	const pages = [core.findNotes(p, q)];
	while (pages.at(-1)!.next) pages.push(core.findNotes(p, q, { after: pages.at(-1)!.next }));
	return { pages, paths: pages.flatMap((page) => page.notes.map((n) => n.path)) };
}

test('pages go on past a folder SQLite does not lower-case, and a hidden note after a full page is no `more`', () => {
	const core = new VaultCore(bunSql(), { conns: () => [], noteLogMs: 0 });
	const made = callCore(core, 'setup', ['Arthur', 'Laptop', 'AAAA', 'home']) as { ok: true; value: { personId: string; deviceId: string } };
	const arthur: Principal = { vault: 'home', person: made.value.personId, device: made.value.deviceId };
	const code = callCore(core, 'invite', [arthur, 'person']) as { ok: true; value: string };
	const joined = core.claim(code.value, 'Basia', "Basia's laptop", 'BBBB', 'home');
	const basia: Principal = { vault: 'home', person: joined.personId, device: joined.deviceId };

	const n = (i: number) => String(i).padStart(3, '0');
	const own = [...Array.from({ length: FIND_PAGE }, (_, i) => `Økonomi/N${n(i)}.md`), ...Array.from({ length: 50 }, (_, i) => `Økonomi/Z${n(i)}.md`)];
	for (let i = 0; i < own.length; i += 100) expect(core.commit(arthur, own.slice(i, i + 100).map((path) => noteOp(path, 'x\n'))).every((r) => r.ok)).toBe(true);
	// Basia's, right after Arthur's last `N` note, under a rule of hers that hides it from him.
	core.setRules(basia, [{ id: 'h', filter: 'file.name == "N199x"', who: [arthur.person], level: 'hidden' }]);
	const [hidden] = core.commit(basia, [noteOp('Økonomi/N199x.md', 'hers\n')]);
	expect(hidden.ok).toBe(true);
	// Premise: hidden from Arthur, there for Basia.
	const hiddenId = (hidden as { fileId: string }).fileId;
	expect(core.findNotes(arthur, '', { id: hiddenId }).notes).toEqual([]);
	expect(core.findNotes(basia, '', { id: hiddenId }).notes.map((x) => x.path)).toEqual(['Økonomi/N199x.md']);

	// Every one of Arthur's notes, over two pages: none skipped after the `Ø` cursor.
	const all = allPages(core, arthur, '');
	expect(all.pages.map((page) => page.notes.length)).toEqual([FIND_PAGE, 50]);
	expect(all.paths).toEqual(own);

	// `/n` matches exactly a page of his notes, then only the hidden one: one page, nothing more to ask for.
	const ns = core.findNotes(arthur, '/n');
	expect(ns.notes).toHaveLength(FIND_PAGE);
	expect(ns).toMatchObject({ more: false });
	expect(ns).not.toHaveProperty('next');
	// Basia, who may see hers, is told of it: it is the one more.
	const hers = allPages(core, basia, '/n');
	expect(hers.paths.at(-1)).toBe('Økonomi/N199x.md');
});

/** A vault whose storage counts what each query hands back, with one person (Arthur) and his full device. */
function countedVault(now: () => number = Date.now) {
	const raw = bunSql();
	const count = { queries: 0, rows: 0 };
	const sql: Sql = {
		all: <T,>(query: string, ...params: SqlValue[]) => {
			const rows = raw.all<T>(query, ...params);
			count.queries++;
			count.rows += rows.length;
			return rows;
		},
		run: (query, ...params) => raw.run(query, ...params),
		tx: (fn) => raw.tx(fn)
	};
	const core = new VaultCore(sql, { conns: () => [], noteLogMs: 0, now });
	const made = callCore(core, 'setup', ['Arthur', 'Laptop', 'AAAA', 'home']) as { ok: true; value: { personId: string; deviceId: string } };
	const arthur: Principal = { vault: 'home', person: made.value.personId, device: made.value.deviceId };
	/** What one call reads from storage: queries made, and rows handed back to JavaScript. */
	const work = <T,>(call: () => T): { result: T; queries: number; rows: number } => {
		count.queries = 0;
		count.rows = 0;
		const result = call();
		return { result, queries: count.queries, rows: count.rows };
	};
	return { core, arthur, work };
}

test('a search reads only the files that may match, a page reads about a page, never the whole vault each time', () => {
	const { core, arthur, work } = countedVault();
	const n = (i: number) => String(i).padStart(3, '0');
	const own = Array.from({ length: 600 }, (_, i) => `Archive/N${n(i)}.md`);
	for (let i = 0; i < own.length; i += 100) expect(core.commit(arthur, own.slice(i, i + 100).map((path) => noteOp(path, 'x\n'))).every((r) => r.ok)).toBe(true);

	// Nothing matches: no file is handed back at all (the rows left are signing the caller in).
	const none = work(() => core.findNotes(arthur, 'nothing like this'));
	expect(none.result).toEqual({ notes: [], more: false });
	expect(none.rows).toBeLessThanOrEqual(5);
	expect(none.queries).toBeLessThanOrEqual(5);
	// One match among 600: that file, and no lookup per file read.
	const one = work(() => core.findNotes(arthur, 'n123'));
	expect(one.result.notes.map((x) => x.path)).toEqual(['Archive/N123.md']);
	expect(one.rows).toBeLessThanOrEqual(6);
	expect(one.queries).toBeLessThanOrEqual(5);

	// The whole vault, page by page: each page reads one chunk, so the total grows with the vault, not its square.
	let page = work(() => core.findNotes(arthur, ''));
	const pages = [page];
	while (page.result.next) {
		const after = page.result.next;
		page = work(() => core.findNotes(arthur, '', { after }));
		pages.push(page);
	}
	expect(pages.flatMap((p) => p.result.notes.map((x) => x.path))).toEqual(own);
	for (const p of pages) {
		expect(p.rows).toBeLessThanOrEqual(FIND_CHUNK + 5);
		expect(p.queries).toBeLessThanOrEqual(5);
	}
});

test("a search's narrowing in storage never drops a file whose shown path matches in JavaScript's lower case", () => {
	let now = 1_000_000;
	const { core, arthur } = countedVault(() => now);
	const code = callCore(core, 'invite', [arthur, 'person']) as { ok: true; value: string };
	const joined = core.claim(code.value, 'Basia', "Basia's laptop", 'BBBB', 'home');
	const basia: Principal = { vault: 'home', person: joined.personId, device: joined.deviceId };
	const paths = [
		// SQLite's `lower` leaves these as they are; JavaScript's makes ASCII of them.
		'Physics/300 \u212a.md',
		'Places/\u0130.md',
		// A capital outside ASCII, searched for in lower case.
		'Økonomi/Budget.md',
		'Plan.md',
		'Plain.md'
	];
	expect(core.commit(arthur, paths.map((path) => noteOp(path, 'x\n'))).every((r) => r.ok)).toBe(true);
	// Basia's own Plan.md, made while Arthur's is still held from her; once both are open, he sees hers named.
	expect(core.commit(basia, [noteOp('Plan.md', 'hers\n')]).every((r) => r.ok)).toBe(true);
	now += 31_000;
	core.tick();
	const found = (q: string) => core.findNotes(arthur, q).notes.map((x) => x.path);
	// Premise: the shared path is shown with her name, which is not in any stored path. (Both sort as `plan.md`,
	// so their order is their random ids'.)
	expect(found('plan').sort()).toEqual(['Plan (Basia).md', 'Plan.md']);

	expect(found('300 k')).toEqual(['Physics/300 \u212a.md']);
	expect(found('places/i')).toEqual(['Places/\u0130.md']);
	expect(found('ØKONOMI/b')).toEqual(['Økonomi/Budget.md']);
	expect(found('(basia)')).toEqual(['Plan (Basia).md']);
	// And a plain search is still exact.
	expect(found('plai')).toEqual(['Plain.md']);
});
