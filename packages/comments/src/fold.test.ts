import { describe, expect, test } from 'bun:test';
import { foldThreads } from './fold';
import type { CommentLine, MessageLine } from './lines';
import { readLines } from './section';

const thread = (id: string, at: string, by = 'ann'): CommentLine => ({ id, type: 'thread', by, name: by.toUpperCase(), at });
const msg = (id: string, threadId: string, at: string, text: string, by = 'ann', extra: Partial<MessageLine> = {}): MessageLine => ({ id, type: 'message', thread: threadId, by, name: by.toUpperCase(), at, text, ...extra });
const state = (type: 'resolve' | 'reopen', id: string, threadId: string, at: string, by = 'bob'): CommentLine => ({ id, type, thread: threadId, by, name: by.toUpperCase(), at });

describe('foldThreads', () => {
	test('messages come in order of time, then id, whatever order the lines are in', () => {
		const [t] = foldThreads([msg('m3', 't1', '2026-01-01T10:02:00Z', 'third'), thread('t1', '2026-01-01T10:00:00Z'), msg('m2', 't1', '2026-01-01T10:01:00Z', 'b'), msg('m1', 't1', '2026-01-01T10:01:00Z', 'a')]);
		expect(t.messages.map((m) => m.text)).toEqual(['a', 'b', 'third']);
		expect(t).toMatchObject({ id: 't1', by: 'ann', name: 'ANN', at: '2026-01-01T10:00:00Z', resolved: false });
		expect(t.resolvedBy).toBeUndefined();
	});

	test('threads come in order of when they were started', () => {
		const threads = foldThreads([thread('zz', '2026-01-02T00:00:00Z'), thread('aa', '2026-01-03T00:00:00Z'), thread('mm', '2026-01-01T00:00:00Z')]);
		expect(threads.map((t) => t.id)).toEqual(['mm', 'zz', 'aa']);
	});

	test('a repeated message id keeps the later write; the message keeps its place', () => {
		const lines = [
			thread('t1', '2026-01-01T10:00:00Z'),
			msg('m1', 't1', '2026-01-01T10:00:00Z', 'first'),
			msg('m2', 't1', '2026-01-01T10:05:00Z', 'edit on phone', 'ann', { edited: '2026-01-02T08:00:00Z' }),
			msg('m2', 't1', '2026-01-01T10:05:00Z', 'edit on laptop', 'ann', { edited: '2026-01-02T09:00:00Z' }),
			msg('m3', 't1', '2026-01-01T10:06:00Z', 'last')
		];
		const forwards = foldThreads(lines)[0].messages;
		const backwards = foldThreads([...lines].reverse())[0].messages;
		expect(forwards.map((m) => m.text)).toEqual(['first', 'edit on laptop', 'last']);
		expect(backwards).toEqual(forwards);
	});

	test('two writes of one message at the same instant: every device picks the same one', () => {
		const a = msg('m1', 't1', 't', 'aaa', 'ann', { edited: 'u' });
		const b = msg('m1', 't1', 't', 'bbb', 'ann', { edited: 'u' });
		expect(foldThreads([a, b])[0].messages).toEqual(foldThreads([b, a])[0].messages);
		expect(foldThreads([a, b])[0].messages[0].text).toBe('bbb');
	});

	test('a deleted message is simply absent: its line was removed', () => {
		const [t] = foldThreads([thread('t1', 'a'), msg('m1', 't1', 'b', 'kept')]);
		expect(t.messages.map((m) => m.id)).toEqual(['m1']);
	});

	test('the last resolve or reopen by time, then id, sets the state', () => {
		const base = [thread('t1', '2026-01-01T00:00:00Z'), msg('m1', 't1', '2026-01-01T00:00:00Z', 'x')];
		const resolved = foldThreads([...base, state('reopen', 'o1', 't1', '2026-01-01T01:00:00Z'), state('resolve', 'r1', 't1', '2026-01-01T02:00:00Z', 'cat')])[0];
		expect(resolved).toMatchObject({ resolved: true, resolvedBy: 'cat' });

		const reopened = foldThreads([...base, state('reopen', 'o1', 't1', '2026-01-01T03:00:00Z'), state('resolve', 'r1', 't1', '2026-01-01T02:00:00Z')])[0];
		expect(reopened.resolved).toBe(false);
		expect(reopened.resolvedBy).toBeUndefined();

		// Same instant: the higher id is last. 'rb' > 'ra'.
		const tie = foldThreads([...base, state('resolve', 'rb', 't1', 'T'), state('reopen', 'ra', 't1', 'T')])[0];
		expect(tie.resolved).toBe(true);
	});

	test('replies whose thread line is missing bring the thread back, from the first reply', () => {
		const [t] = foldThreads([msg('m2', 'gone', '2026-01-01T10:05:00Z', 'later', 'cat'), msg('m1', 'gone', '2026-01-01T10:01:00Z', 'reply', 'bob')]);
		expect(t).toMatchObject({ id: 'gone', by: 'bob', name: 'BOB', at: '2026-01-01T10:01:00Z', resolved: false });
		expect(t.messages.map((m) => m.text)).toEqual(['reply', 'later']);
	});

	test('a lone resolve with no thread line and no messages is not a thread', () =>
		expect(foldThreads([state('resolve', 'r1', 'gone', 't')])).toEqual([]));

	test('a thread line copied in twice counts once', () =>
		expect(foldThreads([thread('t1', 'b'), thread('t1', 'a')]).map((t) => t.at)).toEqual(['a']));

	test('two sections in one note fold into the threads of both', () => {
		const note = [
			'Text.',
			'',
			'<!-- oxidian-comments',
			'{"id":"t1","type":"thread","by":"ann","name":"Ann","at":"2026-01-01T10:00:00Z"}',
			'{"id":"m1","type":"message","thread":"t1","by":"ann","name":"Ann","at":"2026-01-01T10:00:00Z","text":"one"}',
			'-->',
			'',
			'<!-- oxidian-comments',
			'{"id":"t2","type":"thread","by":"bob","name":"Bob","at":"2026-01-01T09:00:00Z"}',
			'{"id":"m2","type":"message","thread":"t2","by":"bob","name":"Bob","at":"2026-01-01T09:00:00Z","text":"two"}',
			'{"id":"m3","type":"message","thread":"t1","by":"bob","name":"Bob","at":"2026-01-01T11:00:00Z","text":"reply to one"}',
			'-->',
			''
		].join('\n');
		const threads = foldThreads(readLines(note));
		expect(threads.map((t) => [t.id, t.messages.map((m) => m.text)])).toEqual([
			['t2', ['two']],
			['t1', ['one', 'reply to one']]
		]);
	});
});
