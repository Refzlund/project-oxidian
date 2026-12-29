import { describe, expect, spyOn, test } from 'bun:test';
import type { Rule } from '@oxidian/access';
import type { Principal } from '@oxidian/protocol';
import { olderRuns } from '../src/core/older-server';
import { updatedVault, type UpdatedVault } from './updated-vault';

/**
 * After an update, rules are asked once more of the notes whose properties can't be read (src/core/rules-again.ts), when all notes have been read
 * again, and by no later start: a note that somebody is typing properties in stays then.
 */
const TWICE = '---\nstatus: a\nstatus: b\n---\n';
const textOf = (path: string) => `for both: ${path}\n`;
const hides = (filter: unknown, id = 'r1') => ({ id, filter, who: 'everyone' as const, level: 'hidden' as const });

type Row = Record<string, string | number | null>;

/** A vault whose notes both people have, each of them with this in front of its text since. */
function vaultOf(notes: Record<string, string>, more: Record<string, string> = {}): UpdatedVault {
	const v = updatedVault();
	v.put({ ...Object.fromEntries(Object.keys(notes).map((path) => [path, textOf(path)])), ...more });
	for (const [path, block] of Object.entries(notes)) v.write(path, block + textOf(path));
	v.wait();
	expect(pathsOf(v)).toEqual(expect.arrayContaining(Object.keys(notes)));
	return v;
}
const pathsOf = (v: UpdatedVault, who: Principal = v.basia!) => v.core.snapshot(who).files.map((file) => file.path).sort();
const listed = (v: UpdatedVault, who = v.arthur) => v.core.unreadNotes(who).map(({ path, why }) => [path, why]);
const rulesOf = (v: UpdatedVault, path: string) => v.core.sharingTree(v.arthur).entries.find((file) => file.path === path)?.mine?.rules;

const factsOf = (v: UpdatedVault, path: string) => JSON.parse(v.sql.all<{ facts: string }>('SELECT facts FROM files WHERE path = ?', path)[0]!.facts);
/** What an older reader kept of a note. */
const readByOlder = (v: UpdatedVault, path: string, facts: object) => v.sql.run('UPDATE files SET facts = ? WHERE path = ?', JSON.stringify(facts), path);
/** What Basia's row says of a file. */
const accessOf = (v: UpdatedVault, path: string) =>
	v.sql.all<Row>('SELECT a.level, a.pending, a.held FROM access a JOIN files f USING (file_id) WHERE f.path = ? AND a.person_id = ?', path, v.basia!.person)[0];
const OPEN = { level: 'edit', pending: null, held: 0 };

/** The vault has these rules, who sees the notes is as before, and it starts again, for the first time after an update. */
function savedByOlder(v: UpdatedVault, rules: Omit<Rule, 'owner'>[]): void {
	const kept = v.sql.all<Row>('SELECT * FROM access');
	v.core.setRules(v.arthur, rules);
	for (const row of kept) v.sql.run('UPDATE access SET level = ?, pending = ?, loosen_at = ?, held = ? WHERE file_id = ? AND person_id = ?', row.level, row.pending, row.loosen_at, row.held, row.file_id, row.person_id);
	v.sql.run("DELETE FROM meta WHERE key = 'rules_again'");
	v.sql.run("UPDATE meta SET value = json_set(value, '$.knows', 1) WHERE key = 'older_runs'");
	v.restart();
}

describe('after the update', () => {
	test("a rule closes a note that can't be read by its place, or where only its properties could tell, and its owner is told of the latter", () => {
		const v = vaultOf({ 'Family/Block.md': TWICE, 'Family/Link.md': `[[${'z'.repeat(5000)}]]\n`, 'Told.md': TWICE, 'Clients/Offer.md': TWICE }, { 'Whole.md': textOf('Whole.md') });
		savedByOlder(v, [hides('file.inFolder("Family")'), hides('file.name == "Told.md" && status == "secret"', 'r2')]);
		const told = spyOn(v.core as unknown as { nudge(what: string, person?: string): void }, 'nudge');
		v.core.tick();
		expect(pathsOf(v)).toEqual(['Clients/Offer.md', 'Whole.md']);
		expect(told.mock.calls).toEqual([['held', v.arthur.person]]);
		expect([listed(v), listed(v, v.basia!)]).toEqual([[['Told.md', 'as-it-was']], []]);
		expect(['Family/Block.md', 'Family/Link.md', 'Told.md'].map((path) => rulesOf(v, path))).toEqual([['r1'], ['r1'], []]);
		expect(pathsOf(v, v.arthur)).toHaveLength(5);
	});

	test('it opens again once it can be read and the rule says nothing of it, after the usual wait', () => {
		const v = vaultOf({ 'Told.md': TWICE });
		savedByOlder(v, [hides('status == "secret"')]);
		v.core.tick();
		v.write('Told.md', `---\nstatus: a\n---\n${textOf('Told.md')}`);
		v.core.tick();
		expect([pathsOf(v), listed(v)]).toEqual([[], []]);
		v.wait();
		expect(pathsOf(v)).toEqual(['Told.md']);
	});

	test('a picture goes with the only note that shows it', () => {
		const v = vaultOf({}, { 'Album.md': 'a ![[fig.png]]\n', 'fig.png': 'fig' });
		v.write('Album.md', `${TWICE}a ![[fig.png]]\n`);
		v.wait();
		expect(pathsOf(v)).toEqual(['Album.md', 'fig.png']);
		savedByOlder(v, [hides('status == "secret"')]);
		v.core.tick();
		expect(pathsOf(v)).toEqual([]);
	});

	test("a picture stays by another note that shows it, also where only this reader finds that", () => {
		const v = vaultOf({}, { 'Album.md': 'a ![[fig.png]]\n', 'Cover.md': '---\ncover: "[[fig.png]]"\n---\nfor both\n', 'fig.png': 'fig' });
		v.write('Album.md', `${TWICE}a ![[fig.png]]\n`);
		v.wait();
		const { shows, ...older } = factsOf(v, 'Cover.md');
		expect(shows).toEqual(['fig.png']);
		readByOlder(v, 'Cover.md', older);
		v.sql.run("DELETE FROM embeds WHERE note_id = (SELECT file_id FROM files WHERE path = 'Cover.md')");
		savedByOlder(v, [hides('status == "secret"')]);
		v.core.tick();
		expect([pathsOf(v), accessOf(v, 'fig.png')]).toEqual([['Cover.md', 'fig.png'], OPEN]);
	});

	describe('each note is read again before rules are asked of it', () => {
		test('a tag in its text answers, which only this reader keeps where Obsidian keeps nothing of the note', () => {
			const v = vaultOf({ 'Linked.md': '---\nsee: "[x]()"\n---\n#ok ' });
			const { inText, ...older } = factsOf(v, 'Linked.md');
			expect(inText.tags).toEqual(['ok']);
			readByOlder(v, 'Linked.md', older);
			savedByOlder(v, [hides('!file.hasTag("ok")')]);
			v.wait();
			expect([pathsOf(v), accessOf(v, 'Linked.md'), listed(v)]).toEqual([['Linked.md'], OPEN, []]);
		});

		test("one that only an older reader couldn't read goes by what it says", () => {
			const v = vaultOf({ 'Open.md': '---\nstatus: open\n---\n', 'Secret.md': '---\nstatus: secret\n---\n' });
			for (const path of ['Open.md', 'Secret.md']) readByOlder(v, path, { error: 'frontmatter', reader: 2 });
			savedByOlder(v, [hides('status == "secret"')]);
			v.wait();
			expect([pathsOf(v), accessOf(v, 'Open.md'), listed(v)]).toEqual([['Open.md'], OPEN, []]);
		});
	});

	test('many are asked in portions, which go on where they were when the server starts again', () => {
		const names = Array.from({ length: 45 }, (_, i) => `N${i}.md`);
		const v = vaultOf({ ...Object.fromEntries(names.map((path) => [path, TWICE])), 'Mended.md': TWICE }, { 'Typed.md': 'for both\n' });
		savedByOlder(v, [hides('status == "secret"')]);
		const left = [pathsOf(v).length];
		v.core.tick();
		// Typed in since: one that could be read then, and one that can be now.
		v.write('Typed.md', '---\nstatus: [\n---\nfor both\n');
		for (const status of ['a', 'b']) v.write('Mended.md', `---\nstatus: ${status}\n---\n${textOf('Mended.md')}`);
		// Another line, and it still can't be read.
		v.write('N44.md', `${TWICE}more\n`);
		for (let i = 0; i < 12; i++) {
			v.core.tick();
			left.push(pathsOf(v).length);
			v.restart();
		}
		expect(left.slice(1).every((n, i) => left[i]! - n <= 20)).toBe(true);
		expect(new Set(left).size).toBeGreaterThan(3);
		expect(pathsOf(v)).toEqual(['Mended.md', 'Typed.md']);
		expect(listed(v)).toHaveLength(45);
	});

	test('notes that show many pictures are asked fewer at a step', () => {
		const pictures = Array.from({ length: 150 }, (_, i) => `p${i}.png`);
		const shows = pictures.map((name) => `![[${name}]]\n`).join('');
		const names = Array.from({ length: 18 }, (_, i) => `N${i}.md`);
		const v = vaultOf(Object.fromEntries(names.map((path) => [path, TWICE + shows])), Object.fromEntries(pictures.map((name) => [name, name])));
		savedByOlder(v, [hides('status == "secret"')]);
		const { rulesAgain, meter } = v.core as unknown as { rulesAgain: { step(...a: unknown[]): unknown }; meter: { asked: number } };
		const step = rulesAgain.step.bind(rulesAgain);
		const steps: { asked: number; left: number }[] = [];
		rulesAgain.step = (...a) => {
			const before = meter.asked;
			const did = step(...a);
			steps.push({ asked: meter.asked - before, left: pathsOf(v).filter((path) => path.endsWith('.md')).length });
			return did;
		};
		v.wait();
		expect(pathsOf(v)).toEqual([]);
		expect(steps.length).toBeGreaterThan(1);
		// (Each note asks for about 2,200.)
		for (const [i, { asked, left }] of steps.entries()) expect([left < (steps[i - 1]?.left ?? names.length), asked < 23_000]).toEqual([true, true]);
	});

	test("what is left of them can't be read: they are listed anew", () => {
		for (const value of ['', '{"older":', '7', 'null', '{"older":OLDER}', '{"older":OLDER,"notes":"all"}', '{"older":OLDER,"notes":[7]}']) {
			const v = vaultOf({ 'Told.md': TWICE });
			savedByOlder(v, [hides('status == "secret"')]);
			v.sql.run("INSERT INTO meta (key, value) VALUES ('rules_again', ?)", value.replace('OLDER', String(olderRuns(v.sql))));
			const said = spyOn(console, 'error').mockImplementation(() => {});
			try {
				v.core.tick();
				expect([value, pathsOf(v), said.mock.calls]).toEqual([value, [], []]);
			} finally {
				said.mockRestore();
			}
		}
	});

	test('one that was mended meanwhile is asked no more, also while its properties are typed again, and the machines of accesses still compare', () => {
		const names = Array.from({ length: 20 }, (_, i) => `N${i}.md`);
		const v = vaultOf({ ...Object.fromEntries(names.map((path) => [path, TWICE])), 'Zoo.md': TWICE });
		const agent = v.agent('Claude');
		v.wait();
		savedByOlder(v, [hides('status == "secret"')]);
		const { head } = v.core.snapshot(agent);
		for (let i = 0; i < 9 && pathsOf(v).length > 1; i++) v.core.tick();
		expect([pathsOf(v), v.core.changes(agent, head).rescope]).toEqual([['Zoo.md'], undefined]);
		v.write('Zoo.md', `---\nstatus: a\n---\n${textOf('Zoo.md')}`);
		v.write('Zoo.md', `---\nstatus: [\n---\n${textOf('Zoo.md')}`);
		v.restart();
		v.wait();
		expect([pathsOf(v), accessOf(v, 'Zoo.md'), v.core.changes(agent, head).rescope]).toEqual([['Zoo.md'], OPEN, true]);
	});

	test("one that only an older reader couldn't read is asked no more once it's typed in, also before it was read again", () => {
		const names = Array.from({ length: 25 }, (_, i) => `N${i}.md`);
		const v = vaultOf({ ...Object.fromEntries(names.map((path) => [path, TWICE])), 'Open.md': '---\nstatus: open\n---\n' });
		readByOlder(v, 'Open.md', { error: 'frontmatter', reader: 2 });
		savedByOlder(v, [hides('status == "secret"')]);
		v.core.tick();
		expect(factsOf(v, 'Open.md')).toEqual({ error: 'frontmatter', reader: 2 });
		v.write('Open.md', `---\nstatus: [\n---\n${textOf('Open.md')}`);
		v.wait();
		expect([pathsOf(v), accessOf(v, 'Open.md')]).toEqual([['Open.md'], OPEN]);
	});

	test('one that others wait for since it was mended opens to them after that wait', () => {
		const names = Array.from({ length: 25 }, (_, i) => `N${i}.md`);
		const v = vaultOf({ ...Object.fromEntries(names.map((path) => [path, TWICE])), 'Mended.md': TWICE });
		v.core.setRules(v.arthur, [hides('status == "secret"')]);
		savedByOlder(v, [hides('status == "secret"')]);
		v.core.tick();
		v.write('Mended.md', `---\nstatus: a\n---\n${textOf('Mended.md')}`);
		expect(accessOf(v, 'Mended.md')).toMatchObject({ level: 'hidden', pending: 'edit' });
		for (let i = 0; i < 9; i++) v.core.tick();
		expect(pathsOf(v)).toEqual([]);
		v.wait();
		expect([pathsOf(v), accessOf(v, 'Mended.md')]).toEqual([['Mended.md'], OPEN]);
	});

	test("the server goes on when the notes can't be listed, and the next start asks", () => {
		const v = vaultOf({ 'Told.md': TWICE });
		savedByOlder(v, [hides('status == "secret"')]);
		const said = spyOn(console, 'error').mockImplementation(() => {});
		const { all } = v.sql;
		try {
			v.sql.all = ((query: string, ...rest: never[]) => {
				if (query.includes(`LIKE '{"error"%'`)) throw new Error('a fault');
				return all.call(v.sql, query, ...rest);
			}) as typeof all;
			v.wait();
			expect(pathsOf(v)).toEqual(['Told.md']);
			expect(said).toHaveBeenCalledTimes(1);
		} finally {
			v.sql.all = all;
			said.mockRestore();
		}
		v.restart();
		v.wait();
		expect(pathsOf(v)).toEqual([]);
	});

	test('the machines of accesses compare once what they have with what they may, and nobody does where all can be read', () => {
		for (const [notes, compares] of [[{ 'Family/Block.md': TWICE }, true], [{}, undefined]] as const) {
			const v = vaultOf({ ...notes, 'Gone.md': TWICE });
			v.move('Gone.md', null);
			const agent = v.agent('Claude');
			v.wait();
			savedByOlder(v, [hides('file.inFolder("Family")')]);
			const { head } = v.core.snapshot(agent);
			v.core.tick();
			expect(pathsOf(v, agent)).toEqual([]);
			expect(v.core.changes(agent, head).rescope).toBe(compares);
			const now = v.core.snapshot(agent).head;
			v.restart();
			v.core.tick();
			expect(v.core.changes(agent, now).rescope).toBeUndefined();
		}
	});

	test('no later start takes a note whose properties are being typed from the others', () => {
		const v = vaultOf({ 'Old.md': TWICE }, { 'Typed.md': '---\nstatus: open\n---\nfor both\n' });
		savedByOlder(v, [hides('status == "secret"')]);
		v.core.tick();
		expect(pathsOf(v)).toEqual(['Typed.md']);
		for (const block of ['---\nstatus: open\nby: [\n---\n', '---\nstatus: open\nby: [a\n---\n']) {
			v.write('Typed.md', `${block}for both\n`);
			for (let i = 0; i < 3; i++) {
				// (At the last one all notes are read again, as a newer reader does.)
				if (i === 2) v.sql.run("DELETE FROM meta WHERE key = 'notes_read'");
				v.restart();
				v.wait();
			}
			expect([pathsOf(v), listed(v)]).toEqual([['Typed.md'], [['Old.md', 'as-it-was']]]);
		}
	});

	test('…but for one after an older server ran once more', () => {
		const v = vaultOf({ 'Again.md': TWICE });
		v.restart();
		v.core.tick();
		const { value } = v.sql.all<{ value: string }>("SELECT value FROM meta WHERE key = 'rules_again'")[0]!;
		savedByOlder(v, [hides('file.name == "Again.md"')]);
		v.sql.run("INSERT INTO meta (key, value) VALUES ('rules_again', ?)", value);
		v.core.tick();
		expect(pathsOf(v)).toEqual([]);
	});

	test('one note that fails stays as it was, and the others are asked', () => {
		const v = vaultOf({ 'A.md': TWICE, 'B.md': TWICE, 'C.md': TWICE });
		savedByOlder(v, [hides('status == "secret"')]);
		const { sharing } = v.core as unknown as { sharing: { recompute(id: string, ...rest: unknown[]): string[] } };
		const id = v.core.snapshot(v.arthur).files.find((file) => file.path === 'B.md')!.fileId;
		const recompute = sharing.recompute.bind(sharing);
		sharing.recompute = (fileId, ...rest) => {
			if (fileId === id) throw new Error('a fault with this one');
			return recompute(fileId, ...rest);
		};
		const said = spyOn(console, 'error').mockImplementation(() => {});
		try {
			v.core.tick();
			expect(said).toHaveBeenCalledTimes(1);
		} finally {
			said.mockRestore();
		}
		expect(pathsOf(v)).toEqual(['B.md']);
	});
});
