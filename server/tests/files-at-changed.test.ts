import { expect, test } from 'bun:test';
import type { CommitOp, CommitResult } from '@oxidian/protocol';
import { VaultCore } from '../src/core/vault';
import { bunSql } from '../src/local/bun-sql';

/**
 * `files/at` says when each file last changed for who asks, by the server's own clock. The plugin holds that against the moment
 * of a phone's last report, so it may be a little late but never early.
 */
function vault() {
	const clock = { now: 1_800_000_000_000 };
	const core = new VaultCore(bunSql(), { conns: () => [], now: () => clock.now, noteLogMs: 30_000 });
	const admin = core.setup('Anna', 'Laptop', 'AAAA');
	const anna = { vault: 'v', person: admin.personId, device: admin.deviceId };
	const { personId, deviceId } = core.claim(core.invite(anna, 'person'), 'Basia', 'Basia', 'BBBB');
	const basia = { vault: 'v', person: personId, device: deviceId };
	return {
		core,
		anna,
		basia,
		/** Lets some seconds go by; returns the time then. */
		after: (seconds: number) => {
			clock.now += seconds * 1000;
			core.tick();
			return clock.now;
		},
		changed: (path: string, who = anna) => core.filesAt(who, [path]).files[path]?.changed,
		// A file's own time only says when it was written: here, long ago.
		commit: (op: CommitOp) => {
			const [result] = core.commit(anna, [op], [], null, false, true);
			expect(result).toMatchObject({ ok: true });
			return result as Extract<CommitResult, { ok: true }>;
		}
	};
}
const note = (path: string): CommitOp => ({ op: 'note', path, update: 'AAA=', mtime: 1 });

test('made, saved again, moved: the moment the server got it', () => {
	const { core, anna, after, changed, commit } = vault();
	const made = after(60);
	const bo = commit(note('People/Bo.md'));
	const [first, second] = ['a'.repeat(64), 'b'.repeat(64)];
	for (const hash of [first, second]) core.chunkPresent(anna, hash, 5);
	const base = (hash: string, before?: { fileId: string; version: number }) => commit({ op: 'put', path: 'Family.base', fileId: before?.fileId, base: before?.version ?? null, hash, size: 5, mtime: 1, chunks: [{ hash, size: 5 }] });
	const family = base(first);
	after(3600);
	expect([changed('People/Bo.md'), changed('people/bo.md'), changed('Family.base')]).toEqual([made, made, made]);

	const saved = after(60);
	base(second, family);
	const moved = after(60);
	commit({ op: 'rename', fileId: bo.fileId, to: 'Family/Bo.md', base: bo.version });
	after(3600);
	expect([changed('Family.base'), changed('Family/Bo.md'), changed('People/Bo.md')]).toEqual([saved, moved, undefined]);
});

test('typed in: never earlier than the last word, also before the log has it', () => {
	const { core, anna, after, changed, commit } = vault();
	const { fileId } = commit(note('Bo.md'));
	const type = (word: string) => core.widgetCommand(anna, { t: 'set-properties', fileId, set: { Word: word } });
	after(3600);
	type('one');
	const last = after(10);
	type('two');
	expect(changed('Bo.md')).toBe(last);
	// Once it's logged, it stays at that.
	after(60);
	const logged = changed('Bo.md')!;
	expect(logged).toBeGreaterThanOrEqual(last);
	after(3600);
	expect(changed('Bo.md')).toBe(logged);
});

test('one that somebody gets to see only now is as new as that, to them alone', () => {
	const { core, anna, basia, after, changed, commit } = vault();
	core.setPathSetting(anna, 'folder', 'People', 'hidden');
	const made = after(60);
	commit(note('People/Bo.md'));
	expect(changed('People/Bo.md', basia)).toBeUndefined();
	const opened = after(3600);
	core.setPathSetting(anna, 'folder', 'People', null);
	after(3600);
	expect(changed('People/Bo.md', basia)).toBeGreaterThanOrEqual(opened);
	expect(changed('People/Bo.md')).toBe(made);
});
