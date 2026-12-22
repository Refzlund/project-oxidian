import { expect, test } from 'bun:test';
import { NoteHistory, NOTE_VERSIONS_MAX } from '../src/core/note-history';
import { migrate } from '../src/core/schema';
import { bunSql } from '../src/local/bun-sql';

const [CLAUDE, OTHER, ARTHUR] = ['agent:a', 'agent:b', 'arthur'];
const tight = { vault: 1000, agent: 100, agents: 150 };

/** A history of its own, with these limits in bytes, and a clock that only `wait` moves. */
function historyOf(limits = tight) {
	const sql = bunSql();
	migrate(sql);
	let now = 1_000_000;
	const history = new NoteHistory(sql, () => now, limits);
	return {
		history,
		wait: (ms = 1000) => (now += ms),
		/** Someone writes `text` over `before` in a note, each change kept. */
		write(file: string, by: string, before: string) {
			now += 1000;
			history.keep(file, before, by);
			history.changedBy(file, `${by}:live`, by);
		},
		texts: (file: string) => history.list(file).map((v) => history.text(file, v.n))
	};
}
const full = expect.objectContaining({ code: 'history-full' });

/** What an agent replaces is kept when someone else wrote it last (`NoteHistory.keepOthers`), and nothing floods it. */
test('the text before an agent’s write is kept only when a person, or an unknown source, changed it last', () => {
	const sql = bunSql();
	migrate(sql);
	const history = new NoteHistory(sql, () => 1_000_000);
	for (const id of ['machine', 'other-machine']) sql.run('INSERT INTO agent_machines (device_id, agent_id, name, created, last_seen) VALUES (?, ?, ?, 0, 0)', id, 'a', id);
	const kept = (source: string | null) => {
		const file = `note after ${source}`;
		// A version a moment old, after which `due` keeps nothing.
		history.keep(file, 'older', null);
		// (Stored before who made it was: the machine says whose it is.)
		if (source !== null) history.changedBy(file, source, null);
		return history.keepOthers(file, 'now', 'machine', 'agent:a') !== null && history.text(file, 2) === 'now';
	};
	expect([null, 'laptop:live', 'laptop:sync', 'widget:phone'].map(kept)).toEqual([true, true, true, true]);
	expect(['machine:sync', 'machine:live', 'widget:machine', 'other-machine:sync', 'widget:other-machine'].map(kept)).toEqual([false, false, false, false, false]);
});

test('an agent’s rewrites push out its own earlier texts of a note, never one a person wrote', () => {
	const { history, write, texts } = historyOf({ vault: 1e9, agent: 1e9, agents: 1e9 });
	for (let i = 0; i < NOTE_VERSIONS_MAX; i++) write('plan', ARTHUR, `person ${i}`);
	write('plan', CLAUDE, 'last of the person');
	for (let i = 0; i < NOTE_VERSIONS_MAX + 20; i++) write('plan', CLAUDE, `claude ${i}`);
	const theirs = texts('plan').filter((text) => !text!.startsWith('claude'));
	expect(theirs).toHaveLength(NOTE_VERSIONS_MAX + 1);
	expect(theirs[0]).toBe('last of the person');
	const own = texts('plan').filter((text) => text!.startsWith('claude'));
	expect([own.length, own[0]]).toEqual([NOTE_VERSIONS_MAX, `claude ${NOTE_VERSIONS_MAX + 19}`]);
	// Nor another agent's, and a person's own go on replacing only each other.
	write('plan', OTHER, 'claude, replaced by the other');
	for (let i = 0; i < NOTE_VERSIONS_MAX + 5; i++) write('plan', OTHER, `other ${i}`);
	expect(texts('plan')).toContain('claude, replaced by the other');
	expect(texts('plan')).toContain('last of the person');
	history.keep('plan', 'one more of the person', ARTHUR);
	expect(texts('plan')).not.toContain('person 0');
	expect(texts('plan')).toContain('person 1');
	expect(texts('plan')).toContain(`claude ${NOTE_VERSIONS_MAX + 19}`);
});

test('what an agent’s changes keep fills its own share alone, and past it the change is refused', () => {
	const { history, write, texts } = historyOf();
	write('deleted', ARTHUR, 'x'.repeat(900));
	// Texts of its own go, wherever they are, to make room for the next.
	history.changedBy('draft', 'machine:live', CLAUDE);
	write('draft', CLAUDE, 'd'.repeat(60));
	history.changedBy('other draft', 'machine:live', CLAUDE);
	write('other draft', CLAUDE, 'e'.repeat(60));
	expect([texts('draft').length, texts('other draft').length]).toEqual([0, 1]);
	// Others' don't: two of a person's fit, the third is refused.
	write('one', CLAUDE, 'a'.repeat(40));
	write('two', CLAUDE, 'b'.repeat(40));
	expect(texts('other draft')).toEqual([]);
	expect(() => history.keep('three', 'c'.repeat(40), CLAUDE)).toThrow(full);
	expect([texts('one').length, texts('two').length, texts('three').length, texts('deleted').length]).toEqual([1, 1, 0, 1]);
	// All agents together have a share too.
	write('four', OTHER, 'f'.repeat(60));
	expect(() => history.keep('five', 'g'.repeat(20), OTHER)).toThrow(full);
	// A person's fill what people have, and take nothing from an agent's.
	write('six', ARTHUR, 'h'.repeat(900));
	expect([texts('deleted').length, texts('six').length, texts('one').length, texts('four').length]).toEqual([0, 1, 1, 1]);
});

test('what a person clears up after an agent makes room for itself, before anything they wrote goes', () => {
	const { history, write, texts } = historyOf();
	write('mine', ARTHUR, 'm'.repeat(300));
	for (const file of ['a', 'b', 'c', 'd']) {
		history.changedBy(file, 'machine:live', CLAUDE);
		write(file, ARTHUR, file.repeat(400));
	}
	expect([texts('mine').length, ...['a', 'b', 'c', 'd'].map((file) => texts(file).length)]).toEqual([1, 0, 0, 0, 1]);
	// Not even the one just cleared up is kept at the cost of theirs.
	history.changedBy('e', 'machine:live', CLAUDE);
	write('mine too', ARTHUR, 'm'.repeat(600));
	write('e', ARTHUR, 'e'.repeat(300));
	expect([texts('mine').length, texts('mine too').length, texts('d').length, texts('e').length]).toEqual([1, 1, 0, 0]);
	// Without any of those left, the oldest of their own goes, as ever.
	write('newer', ARTHUR, 'n'.repeat(300));
	expect([texts('mine').length, texts('mine too').length, texts('newer').length]).toEqual([0, 1, 1]);
});

test('at its full share an agent still changes what it wrote itself, without that being kept', () => {
	const { history, write, texts } = historyOf();
	write('theirs', CLAUDE, 't'.repeat(90));
	history.changedBy('own', 'machine:live', CLAUDE);
	expect(history.keep('own', 'o'.repeat(40), CLAUDE)).toBeNull();
	expect([texts('own').length, texts('theirs').length]).toEqual([0, 1]);
	expect(() => history.keep('more of theirs', 'u'.repeat(40), CLAUDE)).toThrow(full);
});

test('a text counts as an agent’s own only while nobody else wrote after it, also when that was a moment ago', () => {
	const { history, write, wait, texts } = historyOf();
	const isKept = (file: string) => {
		wait();
		for (let i = 0; i < 4; i++) write(file, CLAUDE, `${file} ${i} ${'z'.repeat(40)}`);
		return texts(file).includes('theirs');
	};
	// Two sources taking turns are written down once in half a minute, but not at the cost of whose text it is.
	history.changedBy('typed', 'laptop:live', ARTHUR);
	history.changedBy('typed', 'machine:live', CLAUDE);
	history.changedBy('typed', 'laptop:live', ARTHUR);
	(history as unknown as { recent: Map<string, unknown> }).recent.clear();
	write('typed', CLAUDE, 'theirs');
	expect(isKept('typed')).toBe(true);
	// Brought back by a person, which no source says.
	history.changedBy('restored', 'machine:live', CLAUDE);
	history.takenOver('restored', ARTHUR);
	write('restored', CLAUDE, 'theirs');
	expect(isKept('restored')).toBe(true);
	history.changedBy('own', 'machine:live', CLAUDE);
	write('own', CLAUDE, 'theirs');
	expect(isKept('own')).toBe(false);
});
