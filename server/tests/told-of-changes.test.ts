import { expect, test } from 'bun:test';
import type { AgentFolder, CommitOp, Principal } from '@oxidian/protocol';
import { VaultCore } from '../src/core/vault';
import { bunSql } from '../src/local/bun-sql';
import { noteOf } from './agent-harness';

/** What the log says of files that were moved, renamed or deleted, to people's devices and to the machines of accesses. */
function vault() {
	const clock = { now: 1_800_000_000_000 };
	const sql = bunSql();
	const core = new VaultCore(sql, { conns: () => [], now: () => clock.now, noteLogMs: 0 });
	const as = (made: { personId: string; deviceId: string }): Principal => ({ vault: 'v', person: made.personId, device: made.deviceId });
	const anna = as(core.setup('Anna', 'Laptop', 'key of Anna'));
	const at = (path: string, who = anna) => core.snapshot(who).files.find((file) => file.path === path)!;
	const cursors = new Map<string, number>();
	const v = {
		core,
		sql,
		anna,
		at,
		join: (name: string) => as(core.claim(core.invite(anna, 'person'), name, name, `key of ${name}`)),
		/** Until nothing waits any more. */
		quiet() {
			for (let i = 0; i < 3; i++) {
				clock.now += 31_000;
				core.tick();
			}
		},
		commit(who: Principal, ...ops: CommitOp[]) {
			for (const result of core.commit(who, ops, [], null, false, true)) expect(result).toMatchObject({ ok: true });
			core.tellRescoped();
		},
		note: (path: string): CommitOp => ({ op: 'note', path, update: noteOf(`${path}\n`), mtime: 1 }),
		file(path: string): CommitOp {
			core.chunkPresent(anna, 'chunk', 10);
			return { op: 'put', path, base: null, hash: 'content', size: 10, mtime: 1, chunks: [{ hash: 'chunk', size: 10 }] };
		},
		move: (from: string, to: string, who = anna): CommitOp => ({ op: 'rename', fileId: at(from, who).fileId, base: at(from, who).version, to }),
		remove: (path: string, who = anna, moves = 0): CommitOp => ({ op: 'delete', fileId: at(path, who).fileId, base: at(path, who).version + moves }),
		access(folders: AgentFolder[], more: { includePrivate?: boolean } = {}): Principal {
			const { agentId } = core.agentCreate(anna, { name: 'Helper', folders, includePrivate: false, hidden: [], hiddenExact: false, days: null, ...more } as never, 'hash of its key');
			return { vault: 'v', person: anna.person, device: core.agentSignIn(agentId, 'hash of its key', { name: 'machine' }).device };
		},
		/** Since they last asked: `<action> <path>` for each entry, and whether a machine is to compare what it has. */
		told(who: Principal) {
			const page = core.changes(who, cursors.get(who.device) ?? 0) as ReturnType<VaultCore['changes']> & { rescope?: true };
			cursors.set(who.device, page.next);
			return { says: page.entries.map((entry) => `${entry.action} ${'file' in entry ? entry.file.path : entry.path}`), compares: !!page.rescope };
		}
	};
	return v;
}

test('a delete is told to whoever had the file', () => {
	const v = vault();
	const basia = v.join('Basia');
	v.commit(v.anna, v.note('Site/a.md'), v.note('Site/b.md'), v.note('Other/c.md'));
	v.quiet();
	const [site, other] = [v.access([{ path: 'Site', level: 'edit' }]), v.access([{ path: 'Other', level: 'edit' }])];
	for (const who of [basia, site, other]) v.told(who);

	v.commit(v.anna, v.remove('Site/a.md'));
	expect([v.told(basia), v.told(site), v.told(other)]).toEqual([
		{ says: ['delete Site/a.md'], compares: false },
		{ says: ['delete Site/a.md'], compares: false },
		{ says: [], compares: false }
	]);
	// A machine of one that is made after it, reading from the beginning.
	expect(v.told(v.access([{ path: '', level: 'edit' }]))).toEqual({ says: ['note Site/b.md', 'note Other/c.md'], compares: false });

	// Moved out of its folder and deleted at once.
	const { fileId, version } = v.at('Site/b.md');
	v.commit(v.anna, v.move('Site/b.md', 'Other/b.md'), { op: 'delete', fileId, base: version + 1 });
	expect([v.told(site), v.told(other)]).toEqual([
		{ says: [], compares: true },
		{ says: [], compares: false }
	]);
});

test('a delete that doesn\'t say who had the file: an access compares', () => {
	const v = vault();
	v.commit(v.anna, v.note('Site/a.md'), v.note('Site/b.md'));
	v.quiet();
	const site = v.access([{ path: 'Site', level: 'edit' }]);
	v.told(site);
	v.commit(v.anna, v.remove('Site/a.md'));
	v.sql.run("UPDATE log SET from_path = NULL WHERE action = 'delete'");
	expect(v.told(site)).toEqual({ says: [], compares: true });
	// One from before the access is nothing to it.
	const later = v.access([{ path: 'Site', level: 'edit' }]);
	v.sql.run("UPDATE log SET at = 1 WHERE action = 'delete'");
	expect(v.told(later)).toEqual({ says: ['note Site/b.md'], compares: false });
});

test('a file that left the folders of an access and came back where it is kept from it: the access compares', () => {
	const v = vault();
	v.commit(v.anna, v.note('Site/a.md'), v.note('Other/c.md'));
	v.core.setPathSetting(v.anna, 'folder', 'Site/Own', 'hidden');
	v.quiet();
	const site = v.access([{ path: 'Site', level: 'edit' }]);
	v.told(site);
	v.commit(v.anna, v.move('Site/a.md', 'Other/a.md'));
	v.commit(v.anna, v.move('Other/a.md', 'Site/Own/a.md'));
	expect(v.told(site)).toEqual({ says: [], compares: true });
});

test('a file that an access moves to where it took a marked one away keeps the mark, and is said to have left where it was', () => {
	const v = vault();
	const basia = v.join('Basia');
	const access = v.access([{ path: '', level: 'edit' }], { includePrivate: true });
	v.commit(v.anna, v.note('Site/old.md'));
	v.quiet();
	v.commit(access, v.note('Site/new.md'));
	v.core.setPathSetting(v.anna, 'file', v.at('Site/new.md').fileId, 'hidden');
	v.quiet();
	v.told(basia);
	v.commit(access, v.remove('Site/new.md', access));
	v.commit(access, v.move('Site/old.md', 'Site/new.md', access));
	expect(v.told(basia)).toEqual({ says: ['hidden '], compares: false });
	expect(v.sql.all("SELECT path FROM log WHERE action = 'hidden'")).toEqual([{ path: 'Site/old.md' }]);
	expect(v.core.pathSettings(v.anna)).toContainEqual({ kind: 'file', target: v.at('Site/new.md').fileId, level: 'hidden' });
});

test('an exact folder is listed to who made it so by the name they know', () => {
	const v = vault();
	const basia = v.join('Basia');
	const exact = (who: Principal) => v.core.folders(who).exact;
	const rename = (who: Principal, from: string, to: string) => v.commit(who, { op: 'folder', from, to });
	v.core.setExactFolder(basia, 'Work', true);
	rename(basia, 'Work', 'Work 2');
	expect(exact(basia)).toEqual(['Work 2']);
	// Renamed by somebody else, while there is nothing of it that they see: as any other folder.
	rename(v.anna, 'Work 2', 'Work 3');
	expect(exact(basia)).toEqual([]);
	rename(v.anna, 'Work 3', 'Work 4');
	expect(exact(basia)).toEqual([]);
	// A file they see there, or a name of their own.
	v.commit(v.anna, v.file('Work 4/a.csv'));
	v.quiet();
	expect(exact(basia)).toEqual(['Work 4']);
	v.commit(v.anna, v.remove('Work 4/a.csv'));
	expect(exact(basia)).toEqual([]);
	rename(basia, 'Work 4', 'Work 5');
	expect(exact(basia)).toEqual(['Work 5']);
	rename(v.anna, 'Work 5', 'Work 6');
	v.core.setExactFolder(basia, 'Work 6', true);
	expect(exact(basia)).toEqual(['Work 6']);
	// Still theirs to turn off.
	v.core.setExactFolder(basia, 'Work 6', false);
	expect(exact(basia)).toEqual([]);
});
