import { describe, expect, test } from 'bun:test';
import type { FileMeta } from '@oxidian/protocol';
import { brakeTripped, plan, type DiskState } from './planner';
import type { TreeRecord } from './tree';

const rec: TreeRecord = { path: 'a.png', fileId: 'f1', kind: 'blob', version: 3, hash: 'h1', size: 1, mtime: 1 };
const remote = (over: Partial<FileMeta> = {}): FileMeta => ({
	fileId: 'f1', path: 'a.png', kind: 'blob', scope: 'vault', owner: 'p', version: 3, hash: 'h1', size: 1, mtime: 1,
	deleted: false, level: 'edit', ...over
});
const disk = (hash: string | null): DiskState => (hash ? { exists: true, hash, size: 1, mtime: 1 } : { exists: false });

describe('plan', () => {
	const cases: [string, TreeRecord | undefined, DiskState, FileMeta | null, string][] = [
		['nothing changed', rec, disk('h1'), remote(), 'none'],
		['edited here', rec, disk('h2'), remote(), 'upload'],
		['edited there', rec, disk('h1'), remote({ version: 4, hash: 'h3' }), 'download'],
		['renamed there, same content', rec, disk('h1'), remote({ version: 4 }), 'record'],
		['deleted here', rec, disk(null), remote(), 'delete-remote'],
		['deleted there', rec, disk('h1'), remote({ version: 4, deleted: true }), 'delete-local'],
		['hidden from us now', rec, disk('h1'), null, 'delete-local'],
		['deleted on both', rec, disk(null), remote({ version: 4, deleted: true }), 'forget'],
		['edited here, deleted there: the edit wins', rec, disk('h2'), remote({ version: 4, deleted: true }), 'upload-new'],
		['deleted here, edited there: the edit wins', rec, disk(null), remote({ version: 4, hash: 'h3' }), 'download'],
		['both edited the same way', rec, disk('h3'), remote({ version: 4, hash: 'h3' }), 'record'],
		['both edited differently', rec, disk('h2'), remote({ version: 4, hash: 'h3' }), 'conflict'],
		['new here', undefined, disk('h9'), null, 'upload'],
		['new there', undefined, disk(null), remote(), 'download'],
		['new on both, same bytes', undefined, disk('h1'), remote(), 'record'],
		['new on both, different', undefined, disk('h2'), remote(), 'conflict'],
		['replaced by another file id there', rec, disk('h1'), remote({ fileId: 'f2', hash: 'h5' }), 'download']
	];
	for (const [name, t, d, r, expected] of cases) test(name, () => expect(plan(t, d, r).do).toBe(expected as never));
});

test('the delete brake trips only on large deletes', () => {
	expect(brakeTripped(5, 10, 0.5, 20)).toBe(false);
	expect(brakeTripped(30, 100, 0.5, 20)).toBe(false);
	expect(brakeTripped(60, 100, 0.5, 20)).toBe(true);
});
