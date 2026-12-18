import { expect, test } from 'bun:test';
import { textOf, Y } from '@oxidian/notes';
import { toBase64, type CommitOp, type FindNotesAnswer, type Principal } from '@oxidian/protocol';
import { callCore } from '../src/core/rpc';
import { FIND_PAGE, VaultCore } from '../src/core/vault';
import { bunSql } from '../src/local/bun-sql';

/**
 * Find-notes' page edges, on the vault itself: a folder whose name starts with a capital SQLite doesn't lower-case
 * (`Ø`), where a cursor read in JavaScript's lower case would skip the rest; and a full page followed only by a
 * note hidden from the caller, which must not show as `more` (that would tell them a hidden match exists).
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
