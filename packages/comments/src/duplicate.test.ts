import { expect, test } from 'bun:test';
import { duplicateThreads } from './duplicate';
import { foldThreads } from './fold';
import type { CommentLine } from './lines';

const lines: CommentLine[] = [
	{ id: 't1', type: 'thread', by: 'a', name: 'A', at: '1' },
	{ id: 'm1', type: 'message', thread: 't1', by: 'a', name: 'A', at: '1', text: 'x', extra: true },
	{ id: 't2', type: 'thread', by: 'b', name: 'B', at: '2' },
	{ id: 'm2', type: 'message', thread: 't2', by: 'b', name: 'B', at: '2', text: 'y' },
	{ id: 'r1', type: 'resolve', thread: 't1', by: 'b', name: 'B', at: '3' },
	{ id: 'm1', type: 'message', thread: 't1', by: 'a', name: 'A', at: '1', text: 'x edited', edited: '4' },
	{ id: 'm9', type: 'message', thread: 'orphan', by: 'c', name: 'C', at: '5', text: 'z' }
];

test('copies the chosen threads\' lines under new ids, pointing at the new thread', () => {
	let n = 0;
	const { ids, lines: copies } = duplicateThreads(lines, ['t1', 'orphan'], () => `n${++n}`);
	expect([...ids]).toEqual([
		['t1', 'n1'],
		['orphan', 'n4']
	]);
	expect(copies).toEqual([
		{ id: 'n1', type: 'thread', by: 'a', name: 'A', at: '1' },
		{ id: 'n2', type: 'message', thread: 'n1', by: 'a', name: 'A', at: '1', text: 'x', extra: true },
		{ id: 'n3', type: 'resolve', thread: 'n1', by: 'b', name: 'B', at: '3' },
		{ id: 'n2', type: 'message', thread: 'n1', by: 'a', name: 'A', at: '1', text: 'x edited', edited: '4' },
		{ id: 'n5', type: 'message', thread: 'n4', by: 'c', name: 'C', at: '5', text: 'z' }
	]);
});

test('the copy folds like the original, and the original lines are untouched', () => {
	const before = structuredClone(lines);
	const { ids, lines: copies } = duplicateThreads(lines, ['t1']);
	expect(lines).toEqual(before);
	const [original] = foldThreads(lines).filter((t) => t.id === 't1');
	const [copy] = foldThreads(copies);
	expect(copy.id).toBe(ids.get('t1')!);
	expect(copy.id).toMatch(/^[a-z0-9]{8}$/);
	expect({ ...copy, id: 't1', messages: copy.messages.map((m) => ({ ...m, id: 'm1', thread: 't1' })) }).toEqual(original);
});
