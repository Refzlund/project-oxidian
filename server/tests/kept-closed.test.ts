import { expect, test } from 'bun:test';
import { keepClosed, type Kept, type Standing } from '../src/core/kept-closed';

/** What is kept of a file someone other than its owner changed, from how it stood before and stands now. */
const open: Standing = { says: 'open', level: 'edit' };
const read: Standing = { says: 'open', level: 'read' };
const ruled: Standing = { says: 'open', level: 'hidden' };
const secret: Standing = { says: 'private', level: 'hidden' };
const unread: Standing = { says: 'unread', level: 'hidden' };
const kept = (level: Kept['level'], says: Kept['says'] = null, was: Kept['was'] = null): Kept => ({ level, says, was });

test('opened by someone else: kept as strict as it was', () => {
	for (const [before, now, want] of [
		[open, open, null],
		[open, secret, null],
		[secret, secret, null],
		[secret, open, kept('hidden', 'private')],
		// Not readable now, which hides it from newcomers by itself, but not from an agent that worked on it before.
		[secret, unread, kept(null, 'private')],
		// Nobody could tell what its person had written.
		[unread, open, kept('hidden', 'unread')],
		[unread, unread, null],
		[unread, secret, null],
		// A rule went by what was taken out: agents never go by those.
		[ruled, open, kept('hidden')],
		[read, open, kept('read')],
		[open, read, null],
		// Halfway through writing a frontmatter.
		[open, unread, kept(null, null, 'edit')],
		[read, unread, kept(null, null, 'read')]
	] as const)
		expect([before, now, keepClosed(null, before, now)]).toEqual([before, now, want]);
});

test('kept until it is as strict again by itself, whoever changes it', () => {
	const had = kept('hidden', 'private');
	expect(keepClosed(had, null, open)).toEqual(had);
	expect(keepClosed(had, null, unread)).toEqual(had);
	expect(keepClosed(had, null, secret)).toBeNull();
	expect(keepClosed(kept('read'), null, read)).toBeNull();
	expect(keepClosed(kept('hidden'), null, read)).toEqual(kept('hidden'));
	// Its owner in between: what an agent left unreadable may say anything by now.
	expect(keepClosed(kept(null, null, 'edit'), null, unread)).toBeNull();
});

test('read again by a newer reader: only what was read as Private stays that', () => {
	expect(keepClosed(null, secret, open, true)).toEqual(kept('hidden', 'private'));
	expect(keepClosed(null, unread, open, true)).toBeNull();
});
