import { describe, expect, test } from 'bun:test';
import { foldThreads } from './fold';
import type { CommentLine, MessageLine } from './lines';
import { deleteOwn, deleteThread, editOwn, reopen, reply, resolve, startThread, type Author } from './ops';

const ann: Author = { by: 'ann-id', name: 'Ann' };
const bob: Author = { by: 'bob-id', name: 'Bob' };
/** Hands out `id1`, `id2`, … so expectations can name them. */
const counter = () => {
	let n = 0;
	return () => `id${++n}`;
};

describe('operations', () => {
	test('startThread writes a thread line and its first message, with one time', () => {
		const { threadId, lines } = startThread(ann, 'Look', new Date(Date.UTC(2026, 11, 12, 21, 40, 5)), counter());
		expect(threadId).toBe('id1');
		expect(lines).toEqual([
			{ id: 'id1', type: 'thread', by: 'ann-id', name: 'Ann', at: '2026-12-12T21:40:05.000Z' },
			{ id: 'id2', type: 'message', thread: 'id1', by: 'ann-id', name: 'Ann', at: '2026-12-12T21:40:05.000Z', text: 'Look' }
		]);
	});

	test('reply, resolve and reopen each write one line, keeping an ISO string as given', () => {
		const ids = counter();
		expect(reply(bob, 't', 'ok', '2026-01-01T00:00:00Z', ids)).toEqual({ id: 'id1', type: 'message', thread: 't', by: 'bob-id', name: 'Bob', at: '2026-01-01T00:00:00Z', text: 'ok' });
		expect(resolve(bob, 't', 'T1', ids)).toEqual({ id: 'id2', type: 'resolve', thread: 't', by: 'bob-id', name: 'Bob', at: 'T1' });
		expect(reopen(ann, 't', 'T2', ids)).toEqual({ id: 'id3', type: 'reopen', thread: 't', by: 'ann-id', name: 'Ann', at: 'T2' });
	});

	test('the ops fold into the conversation they describe', () => {
		const ids = counter();
		const { threadId, lines } = startThread(ann, 'Q', 'T1', ids);
		const all: CommentLine[] = [...lines, reply(bob, threadId, 'A', 'T2', ids), resolve(ann, threadId, 'T3', ids)];
		const [t] = foldThreads(all);
		expect(t).toMatchObject({ id: threadId, by: 'ann-id', resolved: true, resolvedBy: 'ann-id' });
		expect(t.messages.map((m) => m.text)).toEqual(['Q', 'A']);
	});

	test('editOwn keeps the id, the send time and unknown fields, and records when it was edited', () => {
		const line: MessageLine = { id: 'm', type: 'message', thread: 't', by: 'ann-id', name: 'Ann', at: 'T1', text: 'old', extra: 1 };
		expect(editOwn(line, ann, 'new', 'T5')).toEqual({ ...line, text: 'new', edited: 'T5' });
	});

	test('editing or deleting someone else\'s message is refused', () => {
		const line: MessageLine = { id: 'm', type: 'message', thread: 't', by: 'bob-id', name: 'Bob', at: 'T1', text: 'x' };
		expect(() => editOwn(line, ann, 'y', 'T2')).toThrow('written by bob-id');
		expect(() => deleteOwn(line, ann)).toThrow('cannot delete');
		expect(deleteOwn(line, bob)).toEqual(['m']);
	});

	test('deleteThread names every line of that thread and no other', () => {
		const lines: CommentLine[] = [
			{ id: 't1', type: 'thread', by: 'a', name: 'A', at: '1' },
			{ id: 'm1', type: 'message', thread: 't1', by: 'a', name: 'A', at: '1', text: 'x' },
			{ id: 't2', type: 'thread', by: 'a', name: 'A', at: '1' },
			{ id: 'm2', type: 'message', thread: 't2', by: 'a', name: 'A', at: '1', text: 'y' },
			{ id: 'r1', type: 'resolve', thread: 't1', by: 'a', name: 'A', at: '2' },
			{ id: 'o1', type: 'reopen', thread: 't1', by: 'a', name: 'A', at: '3' },
			{ id: 'm1', type: 'message', thread: 't1', by: 'a', name: 'A', at: '1', text: 'x2', edited: '4' }
		];
		expect(deleteThread(lines, 't1')).toEqual(['t1', 'm1', 'r1', 'o1']);
	});
});
