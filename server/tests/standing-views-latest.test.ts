import { expect, test } from 'bun:test';
import { SyncError, type CommitOp, type CommitResult, type ServerMessage } from '@oxidian/protocol';
import { VaultCore } from '../src/core/vault';
import { bunSql } from '../src/local/bun-sql';
import type { Conn } from '../src/core/vault';

/** A vault of Anna's with a view of the folder "People" on her device, and what that view is sent. */
function watched() {
	const sent: ServerMessage[] = [];
	const conns: Conn[] = [];
	const clock = { now: 1_800_000_000_000 };
	const core = new VaultCore(bunSql(), { conns: () => conns, now: () => clock.now, noteLogMs: 0 });
	const admin = core.setup('Anna', 'Laptop', 'AAAA');
	const anna = { vault: 'v', person: admin.personId, device: admin.deviceId };
	const commit = (...ops: CommitOp[]) => core.commit(anna, ops, [], null, false, true);
	const done = (results: CommitResult[]) =>
		results.map((result) => {
			expect(result).toMatchObject({ ok: true });
			return result as Extract<CommitResult, { ok: true }>;
		});
	const note = (path: string): CommitOp => ({ op: 'note', path, update: 'AAA=', mtime: 1 });
	const move = (file: { fileId: string; version: number }, to: string, moves = 0): CommitOp => ({ op: 'rename', fileId: file.fileId, to, base: file.version + moves });
	const [bo, cy] = done(commit(note('Notes/Bo.md'), note('Notes/Cy.md')));
	core.subscribe(anna, { id: 'view', filter: 'file.inFolder("People")' });
	core.deliverSubs();
	conns.push({ principal: anna, open: new Set(), save: () => {}, send: (message: string) => sent.push(JSON.parse(message)), close: () => {} } as unknown as Conn);
	const views = () => sent.splice(0).flatMap((message) => (message.t === 'sub' ? [{ added: message.added.map((item) => item.path), changed: message.changed.map((item) => item.path), removed: message.removed }] : []));
	return { core, clock, anna, commit, done, note, move, bo, cy, views };
}

/** However often a file changes in one request, a standing view is sent its latest state, once. */
test('made, moved and deleted at once: one entry for each file, as it is in the end', () => {
	const { commit, done, note, move, bo, cy, views } = watched();
	done(commit(move(bo, 'People/Bo.md'), move(cy, 'People/Cy.md'), move(bo, 'People/Bo Berg.md', 1)));
	expect(views()).toEqual([{ added: ['People/Cy.md', 'People/Bo Berg.md'], changed: [], removed: [] }]);

	done(commit(move(bo, 'People/Bo.md', 2), move(cy, 'People/Cy Dahl.md', 1), { op: 'delete', fileId: bo.fileId, base: bo.version + 3 }));
	expect(views()).toEqual([{ added: [], changed: ['People/Cy Dahl.md'], removed: [bo.fileId] }]);

	// In and out again: it isn't there.
	const [{ fileId }] = done(commit(note('Notes/Di.md')));
	done(commit({ op: 'rename', fileId, to: 'People/Di.md', base: 1 }, { op: 'delete', fileId, base: 2 }));
	expect(views()).toEqual([{ added: [], changed: [], removed: [fileId] }]);
});

test('one of several changes is refused after it began: the others are sent', () => {
	const { core, commit, move, bo, cy, views } = watched();
	const { files } = core as unknown as { files: { afterWrite: (...args: unknown[]) => void } };
	const real = files.afterWrite;
	files.afterWrite = (...args) => {
		if ((args[1] as { path: string }).path === 'People/Cy.md') throw new SyncError('history-full');
		real(...args);
	};
	expect(commit(move(bo, 'People/Bo.md'), move(cy, 'People/Cy.md'))).toMatchObject([{ ok: true }, { ok: false, code: 'history-full' }]);
	expect(views()).toEqual([{ added: ['People/Bo.md'], changed: [], removed: [] }]);
});

test('a note is looked at once a change is through, however many people it is about', () => {
	const { core, clock, anna, commit, done, note } = watched();
	for (const name of ['Basia', 'Cora', 'Dov']) core.claim(core.invite(anna, 'person'), name, name, 'BBBB');
	const [{ fileId }] = done(commit(note('Notes/Di.md')));
	clock.now += 3_600_000;
	core.tick();
	const { subs } = core as unknown as { subs: { touched: (fileId: string) => void } };
	const looks: string[] = [];
	const real = subs.touched.bind(subs);
	subs.touched = (id) => (looks.push(id), real(id));
	core.setPathSetting(anna, 'file', fileId, 'hidden');
	expect(looks).toEqual([fileId]);
});

test('a change within another is looked at when the outer one is through, and not at all when that is refused', () => {
	const { core, commit, done, note } = watched();
	const [{ fileId }] = done(commit(note('Notes/Di.md')));
	const { files, subs } = core as unknown as {
		files: { through: (change: () => void) => void; log: (fileId: string, action: string, path: string) => void };
		subs: { touched: (fileId: string) => void };
	};
	const looks: string[] = [];
	subs.touched = (id) => looks.push(id);
	const inner = () => files.through(() => files.log(fileId, 'note', 'Notes/Di.md'));
	files.through(() => {
		inner();
		inner();
		expect(looks).toEqual([]);
	});
	expect(looks).toEqual([fileId]);
	const refused = () =>
		files.through(() => {
			inner();
			throw new SyncError('history-full');
		});
	expect(refused).toThrow(SyncError);
	expect(looks).toEqual([fileId]);
});
