import { expect, test } from 'bun:test';
import { LIMITS, type CommitOp, type Principal } from '@oxidian/protocol';
import { FIRST_READ_PAGE } from '../src/core/first-read';
import { updatedVault, type UpdatedVault } from './updated-vault';

/** What the server keeps of a device's first read of the log, and how long a page of it may be (`src/core/first-read.ts`). */

/** The devices the server knows to have read the log to its end. */
const through = (v: UpdatedVault): string[] => v.sql.all<{ key: string }>("SELECT key FROM meta WHERE key LIKE 'read-through:%'").map(({ key }) => key.slice('read-through:'.length)).sort();

/** Another device of `by`'s person. */
function device(v: UpdatedVault, by: Principal, name: string): Principal {
	const made = v.core.claim(v.core.invite(by, 'device'), '', name, `key of ${name}`);
	return { vault: by.vault, person: made.personId, device: made.deviceId };
}

/** One file moved so often that the log has this many entries more. */
function longLog(v: UpdatedVault, entries: number): void {
	v.put({ 'a.md': 'words' });
	const { fileId, version } = v.core.snapshot(v.arthur).files.find((f) => f.path === 'a.md')!;
	const ops = Array.from({ length: entries }, (_, i): CommitOp => ({ op: 'rename', fileId, to: i % 2 ? 'a.md' : 'b.md', base: version + i }));
	expect(v.core.commit(v.arthur, ops).filter((r) => !r.ok)).toEqual([]);
}

test('however long a page a device asks for, it gets no more than the longest', () => {
	const v = updatedVault();
	longLog(v, LIMITS.changesPage + 20);
	for (const most of [LIMITS.changesPage, LIMITS.changesPage + 1, 1e9]) {
		const page = v.core.changes(v.arthur, 0, most);
		expect({ most, entries: page.entries.length, more: page.more }).toEqual({ most, entries: LIMITS.changesPage, more: true });
	}
	expect(v.core.changes(v.arthur, 0, 7).entries).toHaveLength(7);
});

test('nothing is kept of a device once it is removed, in whichever way; the others stay through, also when the server starts again', () => {
	const v = updatedVault();
	const basia = v.basia!;
	const [lost, left, stays] = ['Lost phone', 'Old tablet', 'Laptop at home'].map((name) => device(v, v.arthur, name));
	const hers = device(v, basia, 'Her phone');
	const all = [v.arthur, basia, lost, left, stays, hers];
	for (const one of all) v.core.changes(one, 0);
	expect(through(v)).toEqual(all.map((p) => p.device).sort());

	v.core.revokeDevice(v.arthur, lost.device);
	expect(through(v)).toEqual([v.arthur, basia, left, stays, hers].map((p) => p.device).sort());
	v.core.unpair(left);
	expect(through(v)).toEqual([v.arthur, basia, stays, hers].map((p) => p.device).sort());
	v.core.removePerson(v.arthur, basia.person);
	expect(through(v)).toEqual([v.arthur, stays].map((p) => p.device).sort());

	longLog(v, FIRST_READ_PAGE * 2);
	expect(v.core.changes(stays, 0).more).toBe(false);
	v.restart();
	expect(v.core.changes(stays, 0).more).toBe(false);
	// (One line of the page is that Basia's rules went to Arthur, which no device is told.)
	const page = v.core.changes(device(v, v.arthur, 'New phone'), 0);
	expect({ entries: page.entries.length, more: page.more }).toEqual({ entries: FIRST_READ_PAGE - 1, more: true });
});
