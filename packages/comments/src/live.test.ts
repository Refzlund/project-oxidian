import { expect, test } from 'bun:test';
import * as Y from 'yjs';
import { foldThreads } from './fold';
import { deleteThread, editOwn, reply, startThread } from './ops';
import type { MessageLine } from './lines';
import { appendLines, applyEdits, readLines, removeLines, replaceLine, type Edit } from './section';

/*
	Two devices editing one note live through Yjs: each writes its comment as the single edit `section.ts`
	computes on its own copy, and the copies then exchange updates.
*/

/** A device's copy of the note, as Yjs holds it. */
function device(text: string, clientId: number): Y.Text {
	const doc = new Y.Doc();
	doc.clientID = clientId;
	const content = doc.getText('content');
	content.insert(0, text);
	return content;
}

/** Applies one edit to a device's copy, as the editor binding would. */
function apply(content: Y.Text, { from, to, insert }: Edit) {
	content.doc!.transact(() => {
		if (to > from) content.delete(from, to - from);
		if (insert) content.insert(from, insert);
	});
}

/** Sends each copy's changes to the other. */
function exchange(a: Y.Text, b: Y.Text) {
	const toB = Y.encodeStateAsUpdate(a.doc!, Y.encodeStateVector(b.doc!));
	const toA = Y.encodeStateAsUpdate(b.doc!, Y.encodeStateVector(a.doc!));
	Y.applyUpdate(b.doc!, toB);
	Y.applyUpdate(a.doc!, toA);
}

/** Two copies of the same note, the second made from the first's state so they share its history. */
function pair(text: string): [Y.Text, Y.Text] {
	const a = device(text, 1);
	const doc = new Y.Doc();
	doc.clientID = 2;
	Y.applyUpdate(doc, Y.encodeStateAsUpdate(a.doc!));
	return [a, doc.getText('content')];
}

const ann = { by: 'ann', name: 'Ann' };
const bob = { by: 'bob', name: 'Bob' };

test('two replies inserted at once into one section both survive and fold into the thread', () => {
	let n = 0;
	const ids = () => `id${++n}`;
	const started = startThread(ann, 'Question?', '2026-01-01T10:00:00Z', ids);
	const [a, b] = pair(applyEdits('Some text.\n', [appendLines('Some text.\n', started.lines)]));

	apply(a, appendLines(a.toString(), [reply(ann, started.threadId, 'from Ann', '2026-01-01T10:01:00Z', ids)]));
	apply(b, appendLines(b.toString(), [reply(bob, started.threadId, 'from Bob', '2026-01-01T10:02:00Z', ids)]));
	exchange(a, b);

	expect(a.toString()).toBe(b.toString());
	const [thread] = foldThreads(readLines(a.toString()));
	expect(thread.messages.map((m) => m.text)).toEqual(['Question?', 'from Ann', 'from Bob']);
	// Each reply is a whole line of its own: the section still parses line by line.
	expect(readLines(a.toString())).toHaveLength(4);
});

test('two first comments at once make two sections, and both threads are read', () => {
	let n = 0;
	const ids = () => `id${++n}`;
	const [a, b] = pair('Some text.\n');
	apply(a, appendLines(a.toString(), startThread(ann, 'one', '2026-01-01T10:00:00Z', ids).lines));
	apply(b, appendLines(b.toString(), startThread(bob, 'two', '2026-01-01T10:00:01Z', ids).lines));
	exchange(a, b);

	expect(a.toString()).toBe(b.toString());
	expect(a.toString().match(/<!-- oxidian-comments/g)).toHaveLength(2);
	expect(foldThreads(readLines(a.toString())).map((t) => t.messages[0].text)).toEqual(['one', 'two']);
});

test('one message edited on two devices at once: two whole lines, folding keeps the later edit', () => {
	let n = 0;
	const ids = () => `id${++n}`;
	const started = startThread(ann, 'Question?', '2026-01-01T10:00:00Z', ids);
	const [a, b] = pair(applyEdits('Some text.\n', [appendLines('Some text.\n', started.lines)]));
	const message = readLines(a.toString()).find((line) => line.type === 'message') as MessageLine;

	apply(a, replaceLine(a.toString(), editOwn(message, ann, 'edited on A', '2026-01-01T10:05:00Z'))[0]);
	apply(b, replaceLine(b.toString(), editOwn(message, ann, 'edited on B', '2026-01-01T10:06:00Z'))[0]);
	exchange(a, b);

	expect(a.toString()).toBe(b.toString());
	const lines = readLines(a.toString());
	expect(lines.filter((line) => line.id === message.id)).toHaveLength(2);
	expect(foldThreads(lines)[0].messages.map((m) => m.text)).toEqual(['edited on B']);
});

test('an edit racing "Delete thread": the section stays readable and the edited message brings its thread back', () => {
	let n = 0;
	const ids = () => `id${++n}`;
	const kept = startThread(bob, 'Another thread', '2026-01-01T09:00:00Z', ids);
	const started = startThread(ann, 'Question?', '2026-01-01T10:00:00Z', ids);
	const text = applyEdits('Some text.\n', [appendLines('Some text.\n', [...kept.lines, ...started.lines])]);
	const [a, b] = pair(text);
	const message = readLines(text).find((line) => line.type === 'message' && line.thread === started.threadId) as MessageLine;

	apply(a, replaceLine(a.toString(), editOwn(message, ann, 'edited', '2026-01-01T10:05:00Z'))[0]);
	for (const edit of removeLines(b.toString(), deleteThread(readLines(b.toString()), started.threadId)).reverse()) apply(b, edit);
	exchange(a, b);

	expect(a.toString()).toBe(b.toString());
	expect(a.toString().endsWith('-->\n')).toBe(true);
	const threads = foldThreads(readLines(a.toString()));
	expect(threads.map((t) => t.id).sort()).toEqual([kept.threadId, started.threadId].sort());
	expect(threads.find((t) => t.id === started.threadId)!.messages.map((m) => m.text)).toEqual(['edited']);
});
