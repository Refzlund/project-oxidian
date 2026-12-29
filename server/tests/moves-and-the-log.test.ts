import { expect, test } from 'bun:test';
import type { Principal } from '@oxidian/protocol';
import { VaultCore } from '../src/core/vault';
import { bunSql } from '../src/local/bun-sql';
import { noteOf } from './agent-harness';

/** A device says with a move how far it has read the log. Where it hadn't read of a file's folder yet, what the move opens waits for its owner. */
function vault() {
	const clock = { now: 1_800_000_000_000 };
	const core = new VaultCore(bunSql(), { conns: () => [], now: () => clock.now, noteLogMs: 0 });
	const as = (made: { personId: string; deviceId: string }): Principal => ({ vault: 'v', person: made.personId, device: made.deviceId });
	const anna = as(core.setup('Anna', 'Laptop', 'key of Anna'));
	const laptop = as(core.claim(core.invite(anna, 'device'), undefined, 'Another laptop', 'another key of Anna'));
	const join = (name: string) => as(core.claim(core.invite(anna, 'person'), name, name, `key of ${name}`));
	const basia = join('Basia');
	const wait = (ms = 31_000) => {
		clock.now += ms;
		core.tick();
	};
	core.commit(anna, [{ op: 'note', path: 'Diary/day.md', update: noteOf('an ordinary day\n'), mtime: 1 }], [], null, false, true);
	wait();
	wait();
	const before = core.changes(anna, 0).next;
	core.setPathSetting(anna, 'folder', 'Diary', 'hidden');
	const { fileId, version } = core.snapshot(anna).files[0];
	return {
		core,
		anna,
		laptop,
		basia,
		join,
		wait,
		before,
		after: core.changes(anna, 0).next,
		sees: () => core.snapshot(basia).files.map((file) => file.path),
		held: () => core.heldFiles(anna).map((file) => `${file.path} ${file.reason}`),
		/** As a device does that knows all there is. */
		to: (path: string) => core.commit(anna, [{ op: 'rename', fileId, to: path, base: core.snapshot(anna).files[0].version, read: core.changes(anna, 0).next }], [], null, false, true),
		move: (read?: number) => expect(core.commit(anna, [{ op: 'rename', fileId, to: 'Open/day.md', base: version, read }], [], null, false, true)[0]).toMatchObject({ ok: true })
	};
}

test('a move by a device that had read of it opens the file after the usual wait', () => {
	const v = vault();
	expect(v.sees()).toEqual([]);
	v.move(v.after);
	expect([v.sees(), v.held()]).toEqual([[], []]);
	v.wait();
	expect(v.sees()).toEqual(['Open/day.md']);
});

test('one by a device that hadn’t waits, is listed, and opens when its owner shares it', () => {
	const v = vault();
	v.move(v.before);
	v.wait();
	v.wait(3_600_000);
	expect([v.sees(), v.held()]).toEqual([[], ['Open/day.md was-closed']]);
	v.core.release(v.anna, v.core.snapshot(v.anna).files[0].fileId);
	v.wait();
	expect(v.sees()).toEqual(['Open/day.md']);
});

test('one by a device that doesn’t say waits as well', () => {
	const v = vault();
	v.wait(23 * 3_600_000);
	v.move();
	v.wait();
	expect([v.sees(), v.held()]).toEqual([[], ['Open/day.md was-closed']]);
});

test('so does one that says it read further than the log goes', () => {
	const v = vault();
	v.move(v.after + 100);
	v.wait();
	expect([v.sees(), v.held()]).toEqual([[], ['Open/day.md was-closed']]);
});

test('marks and rules that change make the log longer, and that says nothing else to anybody', () => {
	const v = vault();
	for (const set of [
		() => v.core.setPathSetting(v.anna, 'folder', 'Empty', 'hidden'),
		() => v.core.commit(v.anna, [{ op: 'folder', from: 'Empty', to: 'None' }], [], null, false, true),
		() => v.core.setPathSetting(v.anna, 'folder', 'None', null),
		() => v.core.setRules(v.anna, [{ id: 'r', filter: 'file.inFolder("Nothing")', who: 'everyone', level: 'hidden' }])
	]) {
		const before = v.core.changes(v.anna, 0).next;
		set();
		const { next, ...rest } = v.core.changes(v.anna, before);
		expect(next).toBeGreaterThan(before);
		expect(rest).toEqual({ entries: [], more: false });
		expect(v.core.changes(v.basia, before).entries).toEqual([]);
	}
});

test('a move counts by the latest mark, also where nobody had the file', () => {
	const v = vault();
	const known = v.after;
	v.core.setPathSetting(v.anna, 'folder', 'Diary', null);
	v.core.setPathSetting(v.anna, 'folder', 'Diary', 'hidden');
	v.move(known);
	v.wait();
	expect([v.sees(), v.held()]).toEqual([[], ['Open/day.md was-closed']]);
});

test('so does one of a file that was moved into the marked folder since', () => {
	const v = vault();
	const to = (path: string, read: number) => {
		const { fileId, version } = v.core.snapshot(v.anna).files[0];
		expect(v.core.commit(v.anna, [{ op: 'rename', fileId, to: path, base: version, read }], [], null, false, true)[0]).toMatchObject({ ok: true });
	};
	to('Open/day.md', v.after);
	v.wait();
	const known = v.core.changes(v.anna, 0).next;
	to('Diary/day.md', known);
	to('Open/again.md', known);
	v.wait();
	expect([v.sees(), v.held()]).toEqual([[], ['Open/again.md was-closed']]);
});

/** Two closed folders, `Diary` with a file in it and `Letters`, which Anna's devices all know of. */
function two() {
	const v = vault();
	v.core.setPathSetting(v.anna, 'folder', 'Letters', 'hidden');
	const known = v.core.changes(v.anna, 0).next;
	const to = (path: string, read: number) => {
		const { fileId, version } = v.core.snapshot(v.anna).files[0];
		expect(v.core.commit(v.anna, [{ op: 'rename', fileId, to: path, base: version, read }], [], null, false, true)[0]).toMatchObject({ ok: true });
	};
	return { ...v, known, to };
}

test('a move counts by what its device knew of the place it goes to, too: a mark that was taken off there since', () => {
	const v = two();
	v.core.setPathSetting(v.anna, 'folder', 'Letters', null);
	v.to('Letters/day.md', v.known);
	v.wait();
	expect([v.sees(), v.held()]).toEqual([[], ['Letters/day.md was-closed']]);
});

test('and one that went along with its folder', () => {
	const v = two();
	v.core.commit(v.laptop, [{ op: 'folder', from: 'Letters', to: 'Post', read: v.known }], [], null, false, true);
	v.to('Letters/day.md', v.known);
	v.wait();
	expect([v.sees(), v.held()]).toEqual([[], ['Letters/day.md was-closed']]);
	// By a device that has heard of it, it's as its owner says.
	const other = two();
	other.core.commit(other.laptop, [{ op: 'folder', from: 'Letters', to: 'Post', read: other.known }], [], null, false, true);
	other.to('Letters/day.md', other.core.changes(other.anna, 0).next);
	other.wait();
	expect(other.sees()).toEqual(['Letters/day.md']);
});

test('a file’s own mark that was taken off since', () => {
	const v = two();
	const { fileId } = v.core.snapshot(v.anna).files[0];
	v.core.setPathSetting(v.anna, 'file', fileId, 'hidden');
	const known = v.core.changes(v.anna, 0).next;
	v.core.setPathSetting(v.anna, 'file', fileId, null);
	v.to('Open/day.md', known);
	v.wait();
	expect([v.sees(), v.held()]).toEqual([[], ['Open/day.md was-closed']]);
});

test('what somebody else marks is no news of one’s own files', () => {
	const v = two();
	v.core.setPathSetting(v.basia, 'folder', 'Theirs', 'hidden');
	v.to('Open/day.md', v.known);
	v.wait();
	expect([v.sees(), v.held()]).toEqual([['Open/day.md'], []]);
});

test('a folder that goes by a device that hadn’t read of its mark is Private as a whole at its new place, also for what is made there', () => {
	const move = (read: 'before' | 'after') => {
		const v = vault();
		v.core.setPathSetting(v.anna, 'folder', 'Diary', null);
		v.wait();
		const before = v.core.changes(v.anna, 0).next;
		v.core.setPathSetting(v.anna, 'folder', 'Home', 'hidden');
		v.to('Home/Diary/day.md');
		const { fileId, version } = v.core.snapshot(v.anna).files[0];
		const known = read === 'before' ? before : v.core.changes(v.anna, 0).next;
		v.core.commit(v.anna, [{ op: 'folder', from: 'Home/Diary', to: 'Open/Diary', read: known }, { op: 'rename', fileId, to: 'Open/Diary/day.md', base: version, read: known }], [], null, false, true);
		v.core.commit(v.anna, [{ op: 'note', path: 'Open/Diary/new.md', update: noteOf('new\n'), mtime: 1, mayBe: [] }], [], null, false, true);
		v.wait();
		v.wait();
		return { sees: v.sees().sort(), marks: v.core.pathSettings(v.anna).map((set) => set.target).sort() };
	};
	expect(move('before')).toEqual({ sees: [], marks: ['Home', 'Open/Diary'] });
	expect(move('after')).toEqual({ sees: ['Open/Diary/day.md', 'Open/Diary/new.md'], marks: ['Home'] });
});

test('rules that came with somebody’s files', () => {
	const v = vault();
	v.core.setPathSetting(v.anna, 'folder', 'Diary', null);
	const cleo = v.join('Cleo');
	v.core.commit(v.basia, [{ op: 'note', path: 'Team/plan.md', update: noteOf('a plan\n'), mtime: 1 }], [], null, false, true);
	v.core.setRules(v.basia, [{ id: 'r', filter: 'file.inFolder("Team")', who: [cleo.person], level: 'hidden' }]);
	v.wait();
	v.wait();
	const known = v.core.changes(v.anna, 0).next;
	v.core.removePerson(v.anna, v.basia.person);
	const { fileId, version } = v.core.snapshot(v.anna).files.find((file) => file.path === 'Team/plan.md')!;
	v.core.commit(v.anna, [{ op: 'rename', fileId, to: 'Open/plan.md', base: version, read: known }], [], null, false, true);
	v.wait();
	v.wait();
	expect(v.core.snapshot(cleo).files.map((file) => file.path)).toEqual(['Diary/day.md']);
	expect(v.held()).toEqual(['Open/plan.md was-closed']);
});

test('and the old place of a folder, which is closed until its last file has left', () => {
	const v = two();
	for (const name of ['one', 'two']) v.core.commit(v.anna, [{ op: 'note', path: `Letters/${name}.md`, update: noteOf(`${name}\n`), mtime: 1 }], [], null, false, true);
	const letters = v.core.snapshot(v.anna).files.filter((file) => file.path.startsWith('Letters/'));
	const known = v.core.changes(v.anna, 0).next;
	const goes = (n: number) => ({ op: 'rename' as const, fileId: letters[n].fileId, to: letters[n].path.replace('Letters', 'Post'), base: letters[n].version, read: known });
	v.core.commit(v.laptop, [{ op: 'folder', from: 'Letters', to: 'Post', read: known }, goes(0)], [], null, false, true);
	// Anna's other device reads up to here, and the rest of the folder goes after.
	const between = v.core.changes(v.anna, 0).next;
	v.core.commit(v.laptop, [goes(1)], [], null, false, true);
	v.to('Letters/day.md', between);
	v.wait();
	expect([v.sees(), v.held()]).toEqual([[], ['Letters/day.md was-closed']]);
});

test('the new place of a folder as well, from the moment its mark is there', () => {
	const v = two();
	for (const name of ['one', 'two']) v.core.commit(v.anna, [{ op: 'note', path: `Letters/${name}.md`, update: noteOf(`${name}\n`), mtime: 1 }], [], null, false, true);
	v.core.commit(v.anna, [{ op: 'note', path: 'Post/new.md', update: noteOf('new\n'), mtime: 1 }], [], null, false, true);
	const known = v.core.changes(v.anna, 0).next;
	const file = (path: string) => v.core.snapshot(v.anna).files.find((one) => one.path === path)!;
	const goes = (path: string, to: string) => ({ op: 'rename' as const, fileId: file(path).fileId, to, base: file(path).version, read: known });
	// One of its two files is still at the old place, so the mark is at both.
	v.core.commit(v.laptop, [{ op: 'folder', from: 'Letters', to: 'Post', read: known }, goes('Letters/one.md', 'Post/one.md')], [], null, false, true);
	v.core.commit(v.anna, [goes('Post/new.md', 'Open/new.md')], [], null, false, true);
	v.wait();
	v.wait();
	expect([v.sees(), v.held()]).toEqual([[], ['Open/new.md was-closed']]);
});

test('a folder’s own files go as its device says, whatever marks go along with it', () => {
	const v = vault();
	v.core.setPathSetting(v.anna, 'folder', 'Diary/Team/Own', 'hidden');
	v.to('Diary/Team/day.md');
	v.core.commit(v.anna, [{ op: 'note', path: 'Diary/Team/Own/one.md', update: noteOf('one\n'), mtime: 1 }], [], null, false, true);
	const known = v.core.changes(v.anna, 0).next;
	const files = v.core.snapshot(v.anna).files.sort((a, b) => b.path.length - a.path.length);
	// The marked one first: its old mark ends within the same commit.
	const goes = files.map(({ fileId, version, path }) => ({ op: 'rename' as const, fileId, to: path.replace('Diary/Team', 'Team'), base: version, read: known }));
	v.core.commit(v.anna, [{ op: 'folder', from: 'Diary/Team', to: 'Team', read: known }, ...goes], [], null, false, true);
	v.wait();
	expect([v.sees(), v.held()]).toEqual([['Team/day.md'], []]);
});

test('but by one that hadn’t heard of a mark they wait, also once it took marks along itself', () => {
	const v = vault();
	v.core.setPathSetting(v.anna, 'folder', 'Diary/Team/Own', 'hidden');
	v.to('Diary/Team/day.md');
	const known = v.core.changes(v.anna, 0).next;
	v.core.setPathSetting(v.laptop, 'folder', 'Elsewhere', 'hidden');
	v.core.commit(v.anna, [{ op: 'folder', from: 'Diary/Team/Own', to: 'Diary/Own', read: known }], [], null, false, true);
	const { fileId, version } = v.core.snapshot(v.anna).files[0];
	v.core.commit(v.anna, [{ op: 'rename', fileId, to: 'Open/day.md', base: version, read: known }], [], null, false, true);
	v.wait();
	expect([v.sees(), v.held()]).toEqual([[], ['Open/day.md was-closed']]);
});
