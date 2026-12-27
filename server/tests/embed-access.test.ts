import { expect, test } from 'bun:test';
import { SyncError, type CommitOp, type Level, type LogEntry, type Principal } from '@oxidian/protocol';
import { VaultCore, type Conn } from '../src/core/vault';
import { bunSql } from '../src/local/bun-sql';
import { noteOf } from './agent-harness';

/** Which notes decide who sees a file they embed, and what others are told as that changes (src/core/embed-access.ts), asked of the vault itself. */
interface Vault {
	readonly core: VaultCore;
	/** The server starts again: nothing in memory, the same database. */
	restart(): void;
	sql: ReturnType<typeof bunSql>;
	arthur: Principal;
	basia: Principal;
	/** Makes files: a note with this text, or a picture of this content. */
	put(files: Record<string, string>, by?: Principal): string[];
	/** Moves, writes anew or deletes the file at a path. */
	change(path: string, to: { path: string } | { text: string } | null, by?: Principal): void;
	/** What somebody has, without the folders above `under`. */
	sees(who?: Principal, under?: string): Record<string, Level>;
	join(name: string): Principal;
	wait(ms?: number): void;
	/** The entries of somebody's log since the last time they were asked for. */
	told(who?: Principal): { action: string; path: string }[];
}

function vault(): Vault {
	const sql = bunSql();
	let now = 1_800_000_000_000;
	const boot = () => new VaultCore(sql, { conns: (): Conn[] => [], now: () => now });
	let core = boot();
	const as = (made: { personId: string; deviceId: string }): Principal => ({ vault: 'v', person: made.personId, device: made.deviceId });
	const arthur = as(core.setup('Arthur', 'Laptop', 'A'));
	const join = (name: string) => as(core.claim(core.invite(arthur, 'person'), name, name, name));
	const basia = join('Basia');
	const cursor = new Map<string, number>();
	const at = (path: string) => core.snapshot(arthur).files.find((f) => f.path === path)!;
	const picture = (content: string, by: Principal) => {
		core.chunkPresent(by, `chunk of ${content}`, content.length);
		return { hash: content, size: content.length, mtime: 1, chunks: [{ hash: `chunk of ${content}`, size: content.length }] };
	};
	const commit = (by: Principal, op: CommitOp) => core.commit(by, [op])[0];
	const v: Vault = {
		get core() {
			return core;
		},
		restart: () => void (core = boot()),
		sql, arthur, basia, join,
		put: (files, by = arthur) =>
			Object.entries(files).map(([path, text]) => {
				const made = commit(by, path.endsWith('.md') ? { op: 'note', path, update: noteOf(text), mtime: 1 } : { op: 'put', path, base: null, ...picture(text, by) });
				return made.ok ? 'ok' : made.code;
			}),
		change(path, to, by = arthur) {
			const { fileId, version } = at(path);
			if (to === null) expect(commit(by, { op: 'delete', fileId, base: version }).ok).toBe(true);
			else if ('path' in to) expect(commit(by, { op: 'rename', fileId, base: version, to: to.path }).ok).toBe(true);
			else if (path.endsWith('.md')) (core as unknown as { setNoteText(p: Principal, id: string, text: string): void }).setNoteText(by, fileId, to.text);
			else expect(commit(by, { op: 'put', path, fileId, base: version, ...picture(to.text, by) }).ok).toBe(true);
		},
		sees: (who = basia, under = '') => Object.fromEntries(core.snapshot(who).files.filter((f) => f.path.endsWith('.png') && f.path.startsWith(under)).map((f): [string, Level] => [f.path, f.level]).sort(([a], [b]) => (a < b ? -1 : 1))),
		wait(ms = 31_000) {
			now += ms;
			core.tick();
		},
		told(who = basia) {
			const page = core.changes(who, cursor.get(who.person) ?? 0);
			cursor.set(who.person, page.next);
			// What is gone for them is told by its id alone. Where the server says it went from is in its own log.
			const wentFrom = (e: LogEntry & { action: 'hidden' }) => {
				expect(e.path).toBe('');
				return sql.all<{ path: string }>('SELECT path FROM log WHERE seq = ?', e.seq)[0].path;
			};
			return page.entries.map((e) => ({ action: e.action, path: e.action === 'hidden' ? wentFrom(e) : e.file.path })).filter((e) => !e.path.endsWith('.md'));
		}
	};
	return v;
}

const PRIVATE = '---\nprivate: true\n---\n';
/** A vault where these files came one lot after the other, each left alone for a while. */
function quiet(...lots: Record<string, string>[]): Vault {
	const v = vault();
	for (const files of lots) {
		expect(v.put(files)).toEqual(Object.keys(files).map(() => 'ok'));
		for (let i = 0; i < 3; i++) v.wait();
	}
	return v;
}

/** Pictures, a Private note and an open one with what each embeds, and the pictures somebody else then has. */
const CASES: [what: string, pictures: string[], shut: [path: string, embed: string], open: [path: string, embed: string], has: string[]][] = [
	['the only one of its name, by that', ['One/p.png'], ['Diary.md', '![[p.png]]'], ['Trip.md', '![[p.png]]'], ['One/p.png']],
	['two of a name alike, by that', ['One/p.png', 'Two/p.png'], ['Diary.md', '![[p.png]]'], ['Trip.md', '![[p.png]]'], []],
	['two of a name, each by its folder', ['One/p.png', 'Two/p.png'], ['Diary.md', '![[One/p.png]]'], ['Trip.md', '![[Two/p.png]]'], ['Two/p.png']],
	['the same one by its folder', ['One/p.png', 'Two/p.png'], ['Diary.md', '![[One/p.png]]'], ['Trip.md', '![[One/p.png]]'], ['One/p.png', 'Two/p.png']],
	['a whole path that another one ends in', ['One/p.png', 'A/One/p.png'], ['Diary.md', '![[A/One/p.png]]'], ['Trip.md', '![[One/p.png]]'], ['One/p.png']],
	['the same whole path twice', ['One/p.png', 'A/One/p.png'], ['Diary.md', '![[One/p.png]]'], ['Trip.md', '![[One/p.png]]'], ['A/One/p.png', 'One/p.png']],
	['the end of two paths alike', ['A/One/p.png', 'B/One/p.png'], ['Diary.md', '![[One/p.png]]'], ['Trip.md', '![[p.png]]'], []],
	['the one with the shortest path', ['One/p.png', 'Long/way/p.png'], ['Diary.md', '![[Long/way/p.png]]'], ['Trip.md', '![[p.png]]'], ['One/p.png']],
	['each its own beside it', ['Journal/p.png', 'Trips/p.png'], ['Journal/Diary.md', '![](p.png)'], ['Trips/Trip.md', '![](p.png)'], ['Trips/p.png']],
	['each its own further down', ['Journal/In/p.png', 'Trips/In/p.png'], ['Journal/Diary.md', '![[p.png]]'], ['Trips/Trip.md', '![[p.png]]'], ['Trips/In/p.png']],
	['none, from the top with a slash', ['One/p.png', 'Two/p.png'], ['Diary.md', '![[Two/p.png]]'], ['Trip.md', '![[/p.png]]'], ['One/p.png']],
	['one at the top, by its name', ['p.png', 'One/p.png'], ['Diary.md', '![[One/p.png]]'], ['Trip.md', '![[p.png]]'], ['p.png']],
	['from the note, up, beside one that may be any', ['A/p.png', 'B/p.png'], ['A/In/Diary.md', '![](../../p.png)'], ['A/In/Trip.md', '![](../p.png)'], ['A/p.png']],
	['from the note, up, by a Private one', ['A/p.png', 'B/p.png'], ['A/In/Diary.md', '![](../p.png)'], ['Trip.md', '![[p.png]]'], ['B/p.png']],
	['from the note, beside it', ['A/p.png', 'B/p.png'], ['Diary.md', '![[p.png]]'], ['A/Trip.md', '![](./p.png)'], ['A/p.png']],
	['from the note, below it, not from the top', ['A/One/p.png', 'One/p.png'], ['A/Diary.md', '![](./One/p.png)'], ['Trip.md', '![[p.png]]'], ['One/p.png']],
	['in other letters', ['Été/P.png', 'Two/p.png'], ['Diary.md', '![[ÉTÉ/p.PNG]]'], ['Trip.md', '![[P.png]]'], ['Two/p.png']]
];
for (const [what, pictures, shut, open, has] of CASES)
	test(`embeds that name ${what}`, () => {
		const [files, first, second] = [Object.fromEntries(pictures.map((path) => [path, `PNG ${path}`])), { [shut[0]]: `${PRIVATE}${shut[1]}\n` }, { [open[0]]: `${open[1]}\n` }];
		for (const lots of [[files, first, second], [files, second, first], [files, { ...first, ...second }]]) expect(Object.keys(quiet(...lots).sees())).toEqual(has);
		// A picture that comes with its notes or after them may have to wait for its owner, but is never open to more.
		for (const lots of [[first, second, files], [{ ...second, ...first, ...files }]]) expect(has).toEqual(expect.arrayContaining(Object.keys(quiet(...lots).sees())));
	});

test('a file moved to a name another one has is gone for who may not see all notes that may mean it, and where it went isn’t told', () => {
	const v = quiet({ 'One/a.png': 'PNG a', 'Two/b.png': 'PNG b', 'Diary.md': `${PRIVATE}![[b.png]]\n`, 'Trip.md': '![[b.png]] ![[a.png]]\n' });
	expect(v.sees()).toEqual({ 'One/a.png': 'edit', 'Two/b.png': 'edit' });
	v.told();
	v.change('One/a.png', { path: 'Hid/b.png' });
	expect(v.sees()).toEqual({});
	expect(v.told()).toEqual([{ action: 'hidden', path: 'Two/b.png' }, { action: 'hidden', path: 'One/a.png' }]);
	// Back again: open once it's been so for a while, and told then.
	v.change('Hid/b.png', { path: 'One/a.png' });
	v.wait(10_000);
	expect([v.sees(), v.told()]).toEqual([{}, []]);
	v.wait();
	expect(v.sees()).toEqual({ 'One/a.png': 'edit', 'Two/b.png': 'edit' });
	expect(new Set(v.told().map((e) => e.path))).toEqual(new Set(['One/a.png', 'Two/b.png']));
});

test('a new file that nobody else gets is told to nobody, nor is it when it is changed or gone', () => {
	const v = quiet({ 'One/p.png': 'PNG one', 'Diary.md': `${PRIVATE}![[Two/p.png]]\n`, 'Trip.md': '![[p.png]]\n' });
	v.told();
	v.put({ 'Two/p.png': 'PNG two' });
	for (let i = 0; i < 3; i++) v.wait();
	v.change('Two/p.png', { text: 'PNG two again' });
	v.wait();
	v.change('Two/p.png', null);
	v.wait();
	expect(v.told().filter((e) => e.path !== 'One/p.png')).toEqual([]);
	for (const content of ['PNG two', 'PNG two again']) expect([v.core.canReadChunk(v.basia, `chunk of ${content}`), v.core.canReadChunk(v.arthur, `chunk of ${content}`)]).toEqual([false, true]);
});

test('a note that is moved, changed or deleted decides from where it is and by what it embeds then', () => {
	const v = quiet({ 'A/p.png': 'PNG a', 'B/p.png': 'PNG b', 'A/In/Diary.md': `${PRIVATE}![](../p.png)\n`, 'Trip.md': '![[p.png]]\n' });
	expect(v.sees()).toEqual({ 'B/p.png': 'edit' });
	v.change('A/In/Diary.md', { path: 'B/In/Diary.md' });
	expect(v.sees()).toEqual({});
	v.change('B/In/Diary.md', { text: `${PRIVATE}![[A/p.png]]\n` });
	v.change('Trip.md', { text: '![[B/p.png]] ![[A/p.png]]\n' });
	v.wait();
	expect(v.sees()).toEqual({ 'A/p.png': 'edit', 'B/p.png': 'edit' });
	v.change('Trip.md', { text: '![[B/p.png]]\n' });
	expect(v.sees()).toEqual({ 'B/p.png': 'edit' });
	v.change('B/In/Diary.md', null);
	v.wait();
	expect(v.sees()).toEqual({ 'B/p.png': 'edit' });
});

test('the only file of a name is open to others all the while a lane has a copy of it, and is told of to nobody', () => {
	const v = quiet({ 'Site/p.png': 'PNG one', 'Diary.md': `${PRIVATE}![[p.png]]\n`, 'Trip.md': '![[p.png]]\n' });
	v.told();
	const lane = v.core.laneOpen(v.arthur, { name: 'try', base: 'Site' });
	v.core.laneTake(v.arthur, lane.laneId, ['p.png'], false);
	expect(Object.keys(v.sees(v.arthur))).toEqual([`${lane.folder}/p.png`, 'Site/p.png'].sort());
	for (let i = 0; i < 3; i++) v.wait();
	expect(v.sees()).toMatchObject({ 'Site/p.png': 'edit' });
	v.core.laneDiscard(v.arthur, lane.laneId, { seen: Object.fromEntries(v.core.laneDiff(v.arthur, lane.laneId).files.map((f) => [f.path, f.version])) });
	v.wait();
	expect(v.sees()).toEqual({ 'Site/p.png': 'edit' });
	expect(v.told().filter((e) => e.path === 'Site/p.png')).toEqual([]);
});

test('who is invited is shown, and gets, no more than the others have', () => {
	const v = quiet({ 'One/p.png': 'PNG one', 'Two/p.png': 'PNG two', 'Diary.md': `${PRIVATE}![[One/p.png]]\n`, 'Trip.md': '![[p.png]]\n' });
	const offered = () => JSON.stringify(v.core.joinFolders(v.core.invite(v.arthur, 'person'), true, true));
	expect(v.core.invitePreview(v.arthur)).toEqual({ files: 4, edit: 2, read: 0, hidden: 2 });
	expect([offered().includes('One'), offered().includes('Two')]).toEqual([false, true]);
	expect(v.sees(v.join('Carl'))).toEqual({ 'Two/p.png': 'edit' });
	// What somebody else's edit would open is held from them too.
	v.change('Trip.md', { text: '![[p.png]] ![[One/p.png]]\n' }, v.basia);
	v.wait();
	expect([v.sees(), v.sees(v.join('Dora'))]).toEqual([{ 'Two/p.png': 'edit' }, { 'Two/p.png': 'edit' }]);
	expect(offered()).not.toContain('One');
	expect(v.core.heldFiles(v.arthur).map((f) => [f.path, f.reason])).toEqual([['One/p.png', 'held']]);
});

test('a change that is undone leaves nothing behind', () => {
	const v = quiet({ 'One/p.png': 'PNG one', 'Diary.md': `${PRIVATE}![[p.png]]\n`, 'Trip.md': '![[p.png]]\n' });
	const { files } = v.core as unknown as { files: { afterWrite: () => void } };
	const { afterWrite } = files;
	files.afterWrite = () => {
		throw new SyncError('bad-request');
	};
	expect(v.put({ 'Two/p.png': 'PNG two' })).toEqual(['bad-request']);
	files.afterWrite = afterWrite;
	expect(v.sees()).toEqual({ 'One/p.png': 'edit' });
	v.change('Trip.md', { text: 'Again ![[p.png]] ![[q.png]]\n' });
	v.wait();
	expect(v.sees()).toEqual({ 'One/p.png': 'edit' });
});

test('files of somebody removed go by their notes still, for whoever is there and whoever joins', () => {
	const v = vault();
	const carl = v.join('Carl');
	v.put({ 'One/p.png': 'PNG one', 'Two/p.png': 'PNG two', 'Diary.md': `${PRIVATE}![[One/p.png]]\n`, 'Trip.md': '![[p.png]] ![[Two/p.png]]\n' }, carl);
	for (let i = 0; i < 3; i++) v.wait();
	expect([v.sees(v.arthur), v.sees()]).toEqual([{ 'Two/p.png': 'edit' }, { 'Two/p.png': 'edit' }]);
	v.core.removePerson(v.arthur, carl.person);
	v.change('Diary.md', null);
	v.change('Trip.md', { text: 'Trip ![[One/p.png]]\n' });
	v.wait();
	expect([v.sees(v.arthur), v.sees()]).toEqual([{ 'One/p.png': 'edit', 'Two/p.png': 'edit' }, { 'One/p.png': 'edit', 'Two/p.png': 'edit' }]);
	expect(v.sees(v.join('Dora'))).toEqual({ 'One/p.png': 'edit' });
});

test('a file that is moved to where a note surely names it is told gone from where it was, and nothing of where it went', () => {
	const v = quiet({ 'One/p.png': 'PNG one' }, { 'Diary.md': `${PRIVATE}![[Hush/p.png]]\n` });
	expect(v.sees()).toEqual({ 'One/p.png': 'edit' });
	v.told();
	v.change('One/p.png', { path: 'Hush/p.png' });
	v.wait();
	expect([v.sees(), v.told()]).toEqual([{}, [{ action: 'hidden', path: 'One/p.png' }]]);
});

test('a file in a new note is open to others once the note is, not before, though another note may name it', () => {
	const v = quiet({ 'Two/p.png': 'PNG two', 'In/Old/p.png': 'PNG old' }, { 'Trip.md': '![[p.png]]\n' });
	v.put({ 'Diary.md': '' });
	v.wait(1000);
	v.put({ 'One/p.png': 'PNG one' });
	v.change('Diary.md', { text: '![[One/p.png]] ![[In/Old/p.png]]\n' });
	for (let i = 0; i < 9; i++) {
		v.wait(3000);
		// What they had already stays.
		expect(v.sees()).toEqual({ 'In/Old/p.png': 'edit', 'Two/p.png': 'edit' });
	}
	for (let i = 0; i < 3; i++) v.wait(3000);
	expect(v.sees()).toEqual({ 'In/Old/p.png': 'edit', 'One/p.png': 'edit', 'Two/p.png': 'edit' });

	// Private before that: never.
	v.put({ 'Plan.md': '' });
	v.wait(1000);
	v.put({ 'Six/p.png': 'PNG six' });
	v.change('Plan.md', { text: '![[Six/p.png]]\n' });
	v.wait(9000);
	v.change('Plan.md', { text: `${PRIVATE}![[Six/p.png]]\n` });
	for (let i = 0; i < 4; i++) v.wait();
	expect(v.sees()).toEqual({ 'In/Old/p.png': 'edit', 'One/p.png': 'edit', 'Two/p.png': 'edit' });
	expect(v.core.canReadChunk(v.basia, 'chunk of PNG six')).toBe(false);
});

test('a file is open again a while after its note is, and is offered for sharing only when a note that others read surely names it', () => {
	const v = quiet({ 'One/p.png': 'PNG one', 'Two/p.png': 'PNG two', 'Diary.md': `${PRIVATE}![[One/p.png]] ![[Two/p.png]]\n`, 'Trip.md': '![[p.png]]\n' });
	v.change('Diary.md', { text: '![[One/p.png]] ![[Two/p.png]]\n' });
	for (let i = 0; i < 11; i++) v.wait(5000);
	expect(v.sees()).toEqual({});
	for (let i = 0; i < 2; i++) v.wait(5000);
	expect(v.sees()).toEqual({ 'One/p.png': 'edit', 'Two/p.png': 'edit' });
	v.change('Diary.md', { text: `${PRIVATE}![[One/p.png]] ![[Two/p.png]]\n` });
	v.change('Diary.md', null);
	v.wait();
	const held = () => v.core.heldFiles(v.arthur).map((f) => f.path);
	const shown = () => v.core.sharingTree(v.arthur).entries.filter((e) => e.path.endsWith('.png')).map((e) => [e.path, ...(e.mine?.access.map((a) => [a.level, a.held]) ?? [])]);
	expect([v.sees(), held()]).toEqual([{}, []]);
	expect(shown()).toEqual([['One/p.png', ['hidden', false]], ['Two/p.png', ['hidden', false]]]);
	// Somebody else names one: that one is, for as long as they do.
	v.change('Trip.md', { text: '![[p.png]] ![[One/p.png]]\n' }, v.basia);
	v.wait();
	expect([v.sees(), held()]).toEqual([{}, ['One/p.png']]);
	expect(shown()).toEqual([['One/p.png', ['hidden', true]], ['Two/p.png', ['hidden', false]]]);
	v.change('Trip.md', { text: '![[p.png]]\n' }, v.basia);
	v.wait();
	expect([v.sees(), held()]).toEqual([{}, []]);
	expect(shown()).toEqual([['One/p.png', ['hidden', false]], ['Two/p.png', ['hidden', false]]]);
	v.change('Trip.md', { text: '![[p.png]] ![[One/p.png]]\n' }, v.basia);
	v.wait();
	// (Not while its folder is closed: sharing it would open nothing.)
	v.core.setPathSetting(v.arthur, 'folder', 'One', 'hidden');
	expect(held()).toEqual([]);
	v.core.setPathSetting(v.arthur, 'folder', 'One', null);
	v.wait();
	expect(held()).toEqual(['One/p.png']);
	v.core.release(v.arthur, v.core.heldFiles(v.arthur)[0].fileId);
	v.wait();
	expect([v.sees(), held()]).toEqual([{ 'One/p.png': 'edit' }, []]);
});

test('how open somebody’s file is says nothing of a file they may not see, and does of one they may', () => {
	const v = quiet({});
	const carl = v.join('Carl');
	const access = () => v.core.sharingTree(v.basia).entries.find((e) => e.path === 'B/p.png')?.mine?.access.map((a) => [a.level, a.pending, a.held]);
	v.put({ 'B/p.png': 'PNG hers', 'Open.md': '![[p.png]]\n', 'Shut.md': `${PRIVATE}![[p.png]]\n` }, v.basia);
	for (let i = 0; i < 3; i++) v.wait();
	const before = access();
	expect([before, v.sees(carl)]).toEqual([[['edit', null, false], ['edit', null, false]], { 'B/p.png': 'edit' }]);
	v.put({ 'S/p.png': 'PNG his', 'Staff.md': `${PRIVATE}![[S/p.png]]\n` });
	for (let i = 0; i < 3; i++) v.wait();
	expect([access(), v.sees(carl), Object.keys(v.sees())]).toEqual([before, { 'B/p.png': 'edit' }, ['B/p.png']]);
	// His is open to her now: hers and his are alike to her notes, one of which is private.
	v.change('Staff.md', { text: '![[S/p.png]]\n' });
	for (let i = 0; i < 3; i++) v.wait();
	expect([Object.keys(v.sees()), Object.keys(v.sees(carl))]).toEqual([['B/p.png', 'S/p.png'], ['S/p.png']]);
	// And closed again: hers stays closed until she shares it, as it wasn't her who changed that.
	v.change('Staff.md', { text: `${PRIVATE}![[S/p.png]]\n` });
	for (let i = 0; i < 3; i++) v.wait();
	expect([Object.keys(v.sees()), v.sees(carl), v.core.heldFiles(v.basia).map((f) => f.path)]).toEqual([['B/p.png'], {}, ['B/p.png']]);
});

test('who is invited gets a file as its owner has it, also when an access names it in a note', () => {
	const v = vault();
	v.core.removePerson(v.arthur, v.basia.person);
	v.put({ 'One/p.png': 'PNG one', 'Two/p.png': 'PNG two', 'Diary.md': `${PRIVATE}![[One/p.png]]\n`, 'Trip.md': '![[p.png]] ![[Two/p.png]]\n' });
	for (let i = 0; i < 3; i++) v.wait();
	const agent = v.core.agentCreate(v.arthur, { name: 'Claude', folders: [{ path: '', level: 'edit' }], includePrivate: false, hidden: [], hiddenExact: false, days: 1 }, 'hash');
	const machine = v.core.agentSignIn(agent.agentId, 'hash', { name: 'cloud' });
	v.change('Trip.md', { text: '![[p.png]] ![[Two/p.png]] ![[One/p.png]]\n' }, { vault: 'v', person: machine.person, device: machine.device });
	for (let i = 0; i < 3; i++) v.wait();
	expect(v.sees(v.join('Carl'))).toEqual({ 'Two/p.png': 'edit' });
	expect(v.core.heldFiles(v.arthur).map((f) => f.path)).toEqual(['One/p.png']);
});

/** The file Obsidian shows for an embed, as its rule is put in words, with nothing remembered or sorted: `null` none, `undefined` one of several. */
function shows(link: string, note: string, files: readonly string[]): string | null | undefined {
	const low = (s: string) => s.normalize('NFC').toLowerCase();
	const folder = note.split('/').slice(0, -1);
	const relative = /^\.\.?\//.test(link);
	const steps = link.split('/').filter((step) => step !== '.');
	const at = relative ? [...folder] : [];
	for (const step of steps) if (step === '..') at.pop(); else at.push(step);
	const path = low(at.join('/')).replace(/^\//, '');
	const there = files.filter((file) => low(file) === path);
	if (there.length) return there.length === 1 ? there[0] : undefined;
	if (link.startsWith('/')) return null;
	const up = steps.filter((step) => step === '..').length;
	const under = relative ? low(folder.slice(0, Math.max(0, folder.length - up)).map((f) => `${f}/`).join('')) : low(folder.join('/'));
	const ends = files.filter((file) => low(file).endsWith(path));
	const near = ends.filter((file) => low(file).startsWith(under));
	const from = near.length ? near : ends;
	const shortest = from.filter((file) => file.length === Math.min(...from.map((f) => f.length)));
	return !from.length ? null : shortest.length === 1 ? shortest[0] : undefined;
}

test('what an embed means is what Obsidian shows for it, in random vaults', () => {
	let seed = 11;
	const pick = <T>(list: readonly T[]) => list[(seed = (seed * 48271) % 2147483647) % list.length];
	const FOLDERS = ['', 'One/', 'Two/', 'A/', 'A/One/', 'Two/One/', 'MyOne/', 'One/A/', 'One/One/', 'Été/'];
	const LINKS = ['Pic.png', 'pic.PNG', './Pic.png', '../Pic.png', '/Pic.png', 'One/Pic.png', '../One/Pic.png', './One/Pic.png', '/One/Pic.png', '../../One/Pic.png', './../One/Pic.png', 'A/One/Pic.png', 'ne/Pic.png', 'été/Pic.png'];
	const count = { one: 0, several: 0, none: 0 };
	for (let run = 0; run < 400; run++) {
		const files = [...new Set([1, 2, 3, 4].map(() => `${pick(FOLDERS)}Pic.png`))];
		const [link, note] = [pick(LINKS), `${pick(FOLDERS)}Note.md`];
		const v = vault();
		v.put({ ...Object.fromEntries(files.map((path) => [path, `PNG ${path}`])), [note]: `![[${link}]]\n` });
		const { embedAccess } = (v.core as unknown as { sharing: { embedAccess: { naming(row: unknown): { sure: unknown[]; all: unknown[] } } } }).sharing;
		const means = shows(link, note, files);
		count[means === null ? 'none' : means === undefined ? 'several' : 'one']++;
		for (const row of v.sql.all<{ path: string }>("SELECT * FROM files WHERE kind = 'blob'")) {
			const { sure, all } = embedAccess.naming(row);
			const said = `${link} in ${note}, of ${files.join(' ')}: ${row.path}`;
			if (means !== undefined) expect([said, sure.length, all.length]).toEqual(row.path === means ? [said, 1, 1] : [said, 0, 0]);
			else expect([said, sure.length]).toEqual([said, 0]);
		}
	}
	expect(Object.values(count).every((n) => n > 20)).toBe(true);
}, 60_000);

for (const [what, theirs] of [['names one of the admin’s', {}], ['names that path, where they have a file too', { 'One/p.png': 'PNG carl' }]] as const)
	test(`the admin’s own files stay as they are when a note of somebody removed ${what}, for whoever is there and whoever joins`, () => {
		const v = quiet({ 'One/p.png': 'PNG one', 'Diary.md': `${PRIVATE}![[One/p.png]]\n` });
		const carl = v.join('Carl');
		v.put({ ...theirs, 'Carl.md': 'See ![[One/p.png]]\n' }, carl);
		for (let i = 0; i < 3; i++) v.wait();
		const reads = (who: Principal) => v.core.canReadChunk(who, 'chunk of PNG one');
		expect([reads(v.basia), reads(carl)]).toEqual([false, false]);
		v.core.removePerson(v.arthur, carl.person);
		for (let i = 0; i < 4; i++) v.wait();
		expect([reads(v.basia), reads(v.join('Dora'))]).toEqual([false, false]);
		// He is offered to share it, and that does open it, when nothing else is there.
		const held = v.core.heldFiles(v.arthur).filter((f) => f.path.startsWith('One/p'));
		expect(held.length).toBeGreaterThan(0);
		if (!Object.keys(theirs).length) {
			v.core.release(v.arthur, held[0].fileId);
			for (let i = 0; i < 3; i++) v.wait();
			expect(reads(v.basia)).toBe(true);
		}
	});

test('alone again after somebody is removed, the admin’s own files stay as they are for who is invited next', () => {
	const v = vault();
	v.put({ 'Carl.md': 'See ![[One/p.png]]\n' }, v.basia);
	v.put({ 'One/p.png': 'PNG one', 'Diary.md': `${PRIVATE}![[One/p.png]]\n` });
	for (let i = 0; i < 3; i++) v.wait();
	v.core.removePerson(v.arthur, v.basia.person);
	v.wait();
	expect(v.sees(v.join('Carl'))).toEqual({});
});

test('a removed person’s file that is nearer to a note of the admin’s is the one it shows from then on', () => {
	const v = quiet({ 'Long/p.png': 'PNG long', 'Diary.md': `${PRIVATE}![[Long/p.png]]\n`, 'T/Trip.md': '![[p.png]]\n' });
	const carl = v.join('Carl');
	v.put({ 'T/p.png': 'PNG carl', 'C.md': `${PRIVATE}![[T/p.png]]\n` }, carl);
	for (let i = 0; i < 3; i++) v.wait();
	expect(v.sees()).toEqual({ 'Long/p.png': 'edit' });
	v.core.removePerson(v.arthur, carl.person);
	expect(v.sees()).toEqual({});
});

for (const when of ['running on', 'started again just before', 'after a refused change'] as const)
	for (const what of ['one more of its name comes', 'one of its name goes', 'one of its name is moved'] as const)
		test(`a file goes by its notes as ${what}, the server ${when}`, () => {
			const comes = what === 'one more of its name comes';
			// Of three, the Private note shows the one with the shortest path, and the open one, by the same name, what is under its folder.
			const v = comes
				? quiet({ 'One/p.png': 'PNG one', 'Diary.md': `${PRIVATE}![[p.png]]\n`, 'Trip.md': '![[p.png]]\n' })
				: quiet({ 'One/p.png': 'PNG one', 'One/Sub/p.png': 'PNG sub', 'Long/p.png': 'PNG long' }, { 'One/Trip.md': '![[p.png]]\n' }, { 'Diary.md': `${PRIVATE}![[p.png]]\n` });
			const shut = comes ? 'One/p.png' : 'Long/p.png';
			expect(Object.keys(v.sees())).toContain(shut);
			if (when === 'started again just before') v.restart();
			if (when === 'after a refused change') expect(v.put({ 'One/p.png': 'PNG again' })).not.toEqual(['ok']);
			if (comes) v.put({ 'Two/p.png': 'PNG two' });
			else v.change('One/p.png', what === 'one of its name goes' ? null : { path: 'One/q.png' });
			expect(Object.keys(v.sees())).not.toContain(shut);
			for (let i = 0; i < 3; i++) v.wait();
			v.change(shut, { text: 'PNG written since' });
			expect(v.core.canReadChunk(v.basia, 'chunk of PNG written since')).toBe(false);
		});

test('a file moved to the name of somebody else’s is told by its old place, and theirs isn’t touched where they may not see it', () => {
	const hers = { 'B/p.png': 'PNG hers', 'Open.md': '![[p.png]]\n', 'Shut.md': `${PRIVATE}![[p.png]]\n` };
	const v = vault();
	const carl = v.join('Carl');
	v.put({ 'One/x.png': 'PNG one' });
	v.wait();
	v.put({ 'Diary.md': `${PRIVATE}![[p.png]]\n` });
	v.put(hers, v.basia);
	for (let i = 0; i < 3; i++) v.wait();
	const everything = { 'B/p.png': 'edit', 'One/x.png': 'edit' } as const;
	expect([v.sees(), v.sees(carl)]).toEqual([everything, everything]);
	v.told();
	v.told(carl);
	v.change('One/x.png', { path: 'S/p.png' });
	// (His private note may mean either; hers isn't his to close.)
	expect([v.told(), v.told(carl)]).toEqual([[{ action: 'hidden', path: 'One/x.png' }], [{ action: 'hidden', path: 'One/x.png' }]]);
	for (let i = 0; i < 3; i++) v.wait();
	expect([v.sees(carl), v.core.heldFiles(v.basia)]).toEqual([{ 'B/p.png': 'edit' }, []]);

	// To where a rule keeps it from her.
	const w = quiet({ 'One/x.png': 'PNG one' });
	const dora = w.join('Dora');
	w.core.setRules(w.arthur, [{ id: 'r', filter: 'file.inFolder("S")', who: 'everyone', level: 'hidden' }]);
	w.put(hers, w.basia);
	for (let i = 0; i < 3; i++) w.wait();
	w.change('One/x.png', { path: 'S/p.png' });
	expect([w.sees(dora), w.core.heldFiles(w.basia)]).toEqual([{ 'B/p.png': 'edit' }, []]);
	// And to where she does see it: then it counts for her notes.
	w.change('S/p.png', { path: 'T/p.png' });
	for (let i = 0; i < 3; i++) w.wait();
	expect([Object.keys(w.sees()), w.sees(dora)]).toEqual([['B/p.png', 'T/p.png'], { 'T/p.png': 'edit' }]);
});

test('a file that a new note may mean waits for that one, and no more once a Private note may mean it too', () => {
	const v = quiet({ 'A/p.png': 'PNG a', 'B/p.png': 'PNG b', 'Diary.md': `${PRIVATE}Nothing yet\n` });
	const waits = () => Object.fromEntries(v.core.sharingTree(v.arthur).entries.filter((e) => e.path.endsWith('.png')).map((e) => [e.path, e.mine!.access.map((a) => a.pending)]));
	v.put({ 'Trip.md': '![[p.png]]\n' });
	expect([v.sees(), waits()]).toEqual([{}, { 'A/p.png': ['edit'], 'B/p.png': ['edit'] }]);
	v.change('Diary.md', { text: `${PRIVATE}![[p.png]]\n` });
	expect(waits()).toEqual({ 'A/p.png': [null], 'B/p.png': [null] });
	for (let i = 0; i < 3; i++) v.wait();
	expect(v.sees()).toEqual({});
});

test('two files somebody sees from now on both count for theirs of that name', () => {
	const v = vault();
	const carl = v.join('Carl');
	v.put({ 'B/p.png': 'PNG hers', 'Open.md': '![[p.png]]\n', 'Shut.md': `${PRIVATE}![[p.png]]\n` }, v.basia);
	v.core.setPathSetting(v.arthur, 'folder', 'S', 'hidden');
	v.put({ 'S/p.png': 'PNG his', 'S/s/p.png': 'PNG his too', 'T/p.png': 'PNG third' });
	v.core.setPathSetting(v.arthur, 'folder', 'T', 'hidden');
	for (let i = 0; i < 3; i++) v.wait();
	expect(v.sees(carl)).toEqual({ 'B/p.png': 'edit' });
	v.core.setPathSetting(v.arthur, 'folder', 'S', null);
	v.core.setPathSetting(v.arthur, 'folder', 'T', null);
	for (let i = 0; i < 3; i++) v.wait();
	expect(Object.keys(v.sees(carl))).toEqual(['S/p.png', 'S/s/p.png', 'T/p.png']);
});

for (const kind of ['a new note', 'a note that is there', 'a new note, with none left that names it'] as const)
	test(`a picture that an access made goes by its person’s notes, also in ${kind} of the access’s`, () => {
		const v = quiet({ 'Two/p.png': 'PNG two', 'Trip.md': '![[p.png]]\n' });
		const agent = v.core.agentCreate(v.arthur, { name: 'Claude', folders: [{ path: '', level: 'edit' }], includePrivate: false, hidden: [], hiddenExact: false, days: 1 }, 'hash');
		const signedIn = v.core.agentSignIn(agent.agentId, 'hash', { name: 'cloud' });
		const machine = { vault: 'v', person: signedIn.person, device: signedIn.device };
		v.put({ 'One/p.png': 'PNG one' }, machine);
		v.wait(500);
		v.put({ 'Diary.md': `${PRIVATE}![[One/p.png]]\n` });
		for (let i = 0; i < 3; i++) v.wait();
		expect(v.sees()).toEqual({ 'Two/p.png': 'edit' });
		if (kind.endsWith('names it')) {
			v.change('Diary.md', null);
			for (let i = 0; i < 3; i++) v.wait();
		}
		if (kind !== 'a note that is there') v.put({ 'New.md': 'Look ![[One/p.png]]\n' }, machine);
		else v.change('Trip.md', { text: '![[p.png]] ![[One/p.png]]\n' }, machine);
		for (let i = 0; i < 4; i++) v.wait();
		expect([v.sees(), v.core.heldFiles(v.arthur).map((f) => f.path)]).toEqual([{ 'Two/p.png': 'edit' }, ['One/p.png']]);
		// One it made for a note of its own opens with that note.
		expect(v.put({ 'Six/six.png': 'PNG six', 'Six.md': 'Six ![[Six/six.png]]\n' }, machine)).toEqual(['ok', 'ok']);
		for (let i = 0; i < 4; i++) v.wait();
		expect(v.sees(v.basia, 'Six')).toEqual({ 'Six/six.png': 'edit' });
	});

test('a removed person’s nearer file counts from then on also when they had no note', () => {
	const v = quiet({ 'Long/p.png': 'PNG long', 'Diary.md': `${PRIVATE}![[Long/p.png]]\n`, 'T/Trip.md': '![[p.png]]\n' });
	const carl = v.join('Carl');
	v.core.setRules(carl, [{ id: 'r', filter: 'file.inFolder("T")', who: 'everyone', level: 'hidden' }]);
	v.put({ 'T/p.png': 'PNG carl' }, carl);
	for (let i = 0; i < 3; i++) v.wait();
	expect(v.sees()).toEqual({ 'Long/p.png': 'edit' });
	v.core.removePerson(v.arthur, carl.person);
	expect(v.sees()).toEqual({});
});

/** A machine of an access of somebody's, to the whole vault. */
function machineOf(v: Vault, who = v.arthur): Principal {
	const { agentId } = v.core.agentCreate(who, { name: 'Claude', folders: [{ path: '', level: 'edit' }], includePrivate: false, hidden: [], hiddenExact: false, days: 1 }, 'hash');
	const { person, device } = v.core.agentSignIn(agentId, 'hash', { name: 'cloud' });
	return { vault: 'v', person, device };
}

test('an access keeps a picture while others wait for the note it was put in, and is told when they get it no more', () => {
	const v = quiet({ 'A/One/p.png': 'PNG one' }, { 'Open.md': '![[One/p.png]]\n' });
	v.core.setRules(v.arthur, [{ id: 'r', filter: 'file.hasTag("hush")', who: 'everyone', level: 'hidden' }]);
	v.change('Open.md', { text: '#hush\n![[One/p.png]]\n' });
	const machine = machineOf(v);
	expect([v.sees(), v.sees(machine)]).toEqual([{}, {}]);

	// Opened by its owner: nobody has it before the others do.
	v.change('Open.md', { text: '![[One/p.png]]\n' });
	let last = 0;
	for (let s = 0; s < 80 && !last; s += 5) {
		const [hers, its] = [v.sees(), v.sees(machine)];
		expect(its).toEqual(hers);
		if (Object.keys(hers).length) last = s;
		v.wait(5000);
	}
	expect(last).toBeGreaterThan(25);

	// A new picture waits for its note, for everyone. One that is there already stays with the access, whatever new note it's put in.
	v.put({ 'Work/q.png': 'PNG q' });
	for (let i = 0; i < 3; i++) v.wait();
	expect(v.sees(machine, 'Work')).toEqual({ 'Work/q.png': 'edit' });
	v.put({ 'New.md': '![[q.png]]\n' });
	expect(v.sees(machine, 'Work')).toEqual({ 'Work/q.png': 'edit' });
	v.wait(0);
	const { next } = v.core.changes(machine, 0);
	v.change('New.md', { text: '#hush\n![[q.png]]\n' });
	expect([v.sees(v.basia, 'Work'), v.sees(machine, 'Work')]).toEqual([{}, {}]);
	v.wait(0);
	expect(v.core.changes(machine, next).rescope).toBe(true);
});

for (const joins of [false, true])
	test(`a picture that a note names no more by an access’s change isn’t offered for sharing${joins ? ', also once somebody joined' : ''}, and is no more open to who is invited later`, () => {
		const v = vault();
		v.core.removePerson(v.arthur, v.basia.person);
		v.put({ 'Diary.md': `${PRIVATE}![[a/p.png]]\n`, 'X/a/p.png': 'PNG one' });
		for (let i = 0; i < 3; i++) v.wait();
		const machine = machineOf(v);
		const held = () => v.core.heldFiles(v.arthur).map((f) => f.path);
		// From now on the note names that one.
		expect(v.put({ 'a/p.png': 'PNG two' }, machine)).toEqual(['ok']);
		for (let i = 0; i < 3; i++) v.wait();
		expect(held()).toEqual([]);
		expect(v.sql.all('SELECT level, by_notes FROM kept_closed')).toEqual([{ level: 'hidden', by_notes: 1 }]);
		v.restart();
		expect(held()).toEqual([]);
		if (joins) expect(v.sees(v.join('Carl'))).toEqual({});
		expect(held()).toEqual([]);
		// Named in a note that others read it is offered, and theirs once it's shared.
		v.put({ 'Trip.md': '![[X/a/p.png]]\n' }, machine);
		for (let i = 0; i < 3; i++) v.wait();
		expect(held()).toEqual(['X/a/p.png']);
		expect([v.sees(v.join('Dora')), held()]).toEqual([{}, ['X/a/p.png']]);
		v.core.release(v.arthur, v.core.heldFiles(v.arthur)[0].fileId);
		for (let i = 0; i < 2; i++) v.wait();
		expect(v.sees(v.join('Emil'))).toEqual({ 'X/a/p.png': 'edit' });
	});

test('a picture that an access leaves as the one an open note means is offered for sharing, also to an owner who is alone', () => {
	const v = vault();
	v.core.removePerson(v.arthur, v.basia.person);
	v.core.setRules(v.arthur, [{ id: 'r', filter: 'file.hasTag("hush")', who: 'everyone', level: 'hidden' }]);
	v.put({ 'One/p.png': 'PNG one', 'Two/p.png': 'PNG two', 'Diary.md': '#hush\n![[One/p.png]]\n', 'Trip.md': '![[p.png]]\n' });
	for (let i = 0; i < 3; i++) v.wait();
	const machine = machineOf(v);
	const held = () => v.core.heldFiles(v.arthur).map((f) => f.path);
	expect(held()).toEqual([]);
	v.change('Two/p.png', null, machine);
	for (let i = 0; i < 3; i++) v.wait();
	expect(held()).toEqual(['One/p.png']);
	expect([v.sees(v.join('Carl')), held()]).toEqual([{}, ['One/p.png']]);
	// Its owner's own word for it is enough, for whoever comes after that too.
	v.core.release(v.arthur, v.core.heldFiles(v.arthur)[0].fileId);
	v.wait();
	expect([v.sees(v.join('Dora')), held()]).toEqual([{ 'One/p.png': 'edit' }, []]);
});

for (const who of ['somebody who joined while its folder was closed', 'somebody a rule kept it from'] as const)
	test(`a file an access named in a note stays closed until its owner shares it, for ${who} too`, () => {
		const v = vault();
		const others = who.includes('rule');
		// (Her rule first: she never has a limit of her own.)
		if (others) v.core.setRules(v.arthur, [{ id: 'r', filter: 'file.inFolder("One")', who: [v.basia.person], level: 'hidden' }]);
		else v.core.removePerson(v.arthur, v.basia.person);
		v.put({ 'One/p.png': 'PNG one', 'Two/p.png': 'PNG two', 'Diary.md': `${PRIVATE}![[One/p.png]]\n`, 'Trip.md': '![[p.png]]\n' });
		for (let i = 0; i < 3; i++) v.wait();
		v.change('Trip.md', { text: '![[p.png]] ![[One/p.png]]\n' }, machineOf(v));
		for (let i = 0; i < 3; i++) v.wait();
		if (!others) v.core.setPathSetting(v.arthur, 'folder', 'One', 'hidden');
		const them = others ? v.basia : v.join('Carl');
		if (others) v.core.setRules(v.arthur, []);
		else v.core.setPathSetting(v.arthur, 'folder', 'One', null);
		for (let i = 0; i < 4; i++) v.wait();
		const held = () => v.core.heldFiles(v.arthur).map((f) => f.path);
		expect([v.sees(them, 'One'), v.sees(v.join('Dora'), 'One'), held()]).toEqual([{}, {}, ['One/p.png']]);
		v.core.release(v.arthur, v.core.heldFiles(v.arthur)[0].fileId);
		for (let i = 0; i < 3; i++) v.wait();
		expect([v.sees(them, 'One'), held()]).toEqual([{ 'One/p.png': 'edit' }, []]);
	});

for (const who of ['somebody who joined while its folder was closed', 'somebody a rule kept it from'] as const)
	test(`a file an access took from the only note that named it stays closed until its owner shares it, for ${who} too`, () => {
		const v = vault();
		const others = who.includes('rule');
		if (others) v.core.setRules(v.arthur, [{ id: 'r', filter: 'file.inFolder("X")', who: [v.basia.person], level: 'hidden' }]);
		else v.core.removePerson(v.arthur, v.basia.person);
		v.put({ 'Diary.md': `${PRIVATE}![[a/p.png]]\n`, 'X/a/p.png': 'PNG one' });
		for (let i = 0; i < 3; i++) v.wait();
		v.put({ 'a/p.png': 'PNG two' }, machineOf(v));
		for (let i = 0; i < 3; i++) v.wait();
		if (!others) v.core.setPathSetting(v.arthur, 'folder', 'X', 'hidden');
		const them = others ? v.basia : v.join('Carl');
		if (others) v.core.setRules(v.arthur, []);
		else v.core.setPathSetting(v.arthur, 'folder', 'X', null);
		for (let i = 0; i < 4; i++) v.wait();
		expect([v.sees(them, 'X'), v.sees(v.join('Dora'), 'X'), v.core.heldFiles(v.arthur)]).toEqual([{}, {}, []]);
		// Its owner is offered that once a note others read names it.
		v.put({ 'Trip.md': '![[X/a/p.png]]\n' });
		for (let i = 0; i < 3; i++) v.wait();
		const held = v.core.heldFiles(v.arthur);
		expect([v.sees(them, 'X'), held.map((f) => f.path)]).toEqual([{}, ['X/a/p.png']]);
		v.core.release(v.arthur, held[0].fileId);
		for (let i = 0; i < 3; i++) v.wait();
		expect(v.sees(them, 'X')).toEqual({ 'X/a/p.png': 'edit' });
	});

test('somebody who has a file that is kept from whoever is invited next keeps it, whatever new note it’s put in', () => {
	const v = vault();
	const carl = v.join('Carl');
	v.core.setRules(v.arthur, [{ id: 'r', filter: 'file.hasTag("hush")', who: [carl.person], level: 'hidden' }]);
	v.put({ 'Note.md': '#hush\n![[a/p.png]]\n', 'X/a/p.png': 'PNG one' });
	for (let i = 0; i < 3; i++) v.wait();
	expect([v.sees(), v.sees(carl)]).toEqual([{ 'X/a/p.png': 'edit' }, {}]);
	// Somebody else opens the note, which stays held from Carl; and then an access takes the picture out of it.
	v.change('Note.md', { text: '![[a/p.png]]\n' }, v.basia);
	v.wait();
	v.put({ 'a/p.png': 'PNG two' }, machineOf(v));
	for (let i = 0; i < 3; i++) v.wait();
	expect(v.sql.all("SELECT k.level, k.by_notes FROM kept_closed k JOIN files f ON f.file_id = k.file_id WHERE f.path = 'X/a/p.png'")).toEqual([{ level: 'hidden', by_notes: 1 }]);
	v.put({ 'X/New.md': '![](./a/p.png)\n' });
	expect(v.sees(v.basia, 'X')).toEqual({ 'X/a/p.png': 'edit' });
	for (let i = 0; i < 3; i++) v.wait();
	expect(v.sees(v.basia, 'X')).toEqual({ 'X/a/p.png': 'edit' });
});
