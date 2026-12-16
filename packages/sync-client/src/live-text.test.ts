import { expect, test } from 'bun:test';
import * as Y from 'yjs';
import { LiveText, type LiveTextView } from './live-text';
import type { LiveNote } from './live-notes';

/** A view that records what it was handed and holds its text as is. */
function recordingView(text = ''): LiveTextView & { got: string[]; text_: string } {
	return {
		got: [],
		text_: text,
		text() {
			return this.text_;
		},
		incoming(t: string) {
			this.got.push(t);
			this.text_ = t;
			return false;
		},
		sent() {}
	};
}

/**
 * A note whose segment can be missing for a while, as while `reset` starts it again from the server: `swap`
 * takes it away, `whole` brings a new one with `text` and tells the layout listeners.
 */
function swappingNote(text: string) {
	let doc: Y.Doc | null = new Y.Doc();
	doc.getText('content').insert(0, text);
	const layout: (() => void)[] = [];
	const note = {
		fileId: 'f',
		get doc() {
			return doc!;
		},
		get text() {
			return doc!.getText('content');
		},
		segments: () => [doc!.getText('content')],
		keys: () => ['f'],
		ready: () => doc !== null,
		onLayout: (fn: () => void) => layout.push(fn),
		awareness: null as never,
		level: 'edit' as const,
		onClosed() {},
		close() {}
	};
	return {
		note: note as unknown as LiveNote,
		swap: () => (doc = null),
		whole: (t: string) => {
			doc = new Y.Doc();
			doc.getText('content').insert(0, t);
			for (const fn of layout) fn();
		}
	};
}

test('a view bound while the note is being started again reads nothing until it is whole, then gets its text', async () => {
	const n = swappingNote('old\n');
	n.swap();
	const view = recordingView();
	// Reading the segments now would throw (or hand over a part of the note): it waits.
	const live = new LiveText(n.note, view);
	expect(view.got).toEqual([]);
	n.whole('from the server\n');
	await Bun.sleep(0);
	expect(view.got).toEqual(['from the server\n']);
	live.close();
});

test('a local change made while the note is mid-swap is sent once it is whole, not lost and not thrown', async () => {
	const n = swappingNote('a\n');
	const view = recordingView('a\n');
	const live = new LiveText(n.note, view);
	n.swap();
	view.text_ = 'a\nb\n';
	live.changed();
	await Bun.sleep(0);
	n.whole('a\n');
	await Bun.sleep(0);
	expect(n.note.segments()[0].toString()).toBe('a\nb\n');
	live.close();
});

test('released, the note is let go without its document written over the file; nothing more goes either way', async () => {
	const doc = new Y.Doc();
	doc.getText('content').insert(0, 'a\n');
	const calls: string[] = [];
	const note = {
		fileId: 'f',
		doc,
		segments: () => [doc.getText('content')],
		keys: () => ['f'],
		onLayout() {},
		awareness: null as never,
		level: 'edit' as const,
		onClosed() {},
		close: () => calls.push('close'),
		release: (base?: string) => calls.push(`release ${base ?? '(agreed)'}`)
	};
	const view = recordingView('a\n');
	const live = new LiveText(note as unknown as LiveNote, view);
	const handed = view.got.length;
	live.release();
	expect(calls).toEqual(['release (agreed)']);
	// Let go: someone else's change doesn't reach the view, and a change of the view's isn't sent.
	doc.getText('content').insert(0, 'theirs ');
	view.text_ = 'a\nmine\n';
	live.changed();
	live.sync();
	await Bun.sleep(0);
	expect(view.got.length).toBe(handed);
	expect(doc.getText('content').toString()).toBe('theirs a\n');
	// Once only, whichever way it's let go again.
	live.release('x');
	live.close();
	expect(calls).toEqual(['release (agreed)']);
	// A base, when given, is what the file is merged against.
	const again = new LiveText(note as unknown as LiveNote, recordingView('theirs a\n'));
	again.release('saved\n');
	expect(calls).toEqual(['release (agreed)', 'release saved\n']);
});
