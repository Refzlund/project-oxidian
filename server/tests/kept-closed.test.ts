import { expect, test } from 'bun:test';
import { keepClosed, UNTIL_READ, type Change, type Kept, type Standing } from '../src/core/kept-closed';

/** What is kept of a file, from who changed it, how it stood before and how it stands now. */
const open: Standing = { says: 'open', level: 'edit' };
const read: Standing = { says: 'open', level: 'read' };
const ruled: Standing = { says: 'open', level: 'hidden' };
const secret: Standing = { says: 'private', level: 'hidden' };
const unread: Standing = { says: 'unread', level: 'hidden' };
const kept = (level: Kept['level'], says: Kept['says'] = null, was: Kept['was'] = null, until: Kept['until'] = null): Kept => ({ level, says, was, until });
/** When a wait that starts with the change ends. */
const LATER = 30_000;
const after = (had: Kept | null, by: Change['by'], stood: Standing, now: Standing, until = LATER) => keepClosed(had, { by, stood, now, until });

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
		expect([before, now, after(null, 'other', before, now)]).toEqual([before, now, want]);
});

test("its owner's own move that no device saw: kept only where nobody could read it", () => {
	const moved = (had: Kept | null, stood: Standing, now: Standing) => keepClosed(had, { by: 'other', stood, now, until: LATER, unseen: true });
	expect(moved(null, ruled, open)).toEqual(kept('hidden'));
	expect(moved(null, ruled, read)).toEqual(kept('hidden'));
	expect(moved(null, secret, open)).toEqual(kept('hidden', 'private'));
	expect(moved(null, read, open)).toBeNull();
	// What somebody else's change kept of it stays, as after any move.
	expect(moved(kept('read'), read, open)).toEqual(kept('read'));
	expect(moved(kept('hidden'), read, open)).toEqual(kept('hidden'));
});

test('kept until it is as strict again by itself, whoever changes it', () => {
	const had = kept('hidden', 'private');
	for (const by of ['owner', 'system'] as const) {
		expect(after(had, by, open, open)).toEqual(had);
		expect(after(had, by, open, unread)).toEqual(had);
		expect(after(had, by, open, secret)).toBeNull();
		expect(after(kept('read'), by, open, read)).toBeNull();
		expect(after(kept('hidden'), by, open, read)).toEqual(kept('hidden'));
		// Its owner in between: what an agent left unreadable may say anything by now.
		expect(after(kept(null, null, 'edit'), by, unread, unread)).toBeNull();
	}
});

test("its owner's own opening waits, and only what was Private does", () => {
	const waits = kept(null, 'private', null, LATER);
	expect(after(null, 'owner', secret, open)).toEqual(waits);
	expect(after(null, 'owner', secret, unread, UNTIL_READ)).toEqual(kept(null, 'private', null, UNTIL_READ));
	for (const stood of [open, unread]) expect(after(null, 'owner', stood, open)).toBeNull();
	// Shared by its owner as it is, or handed over.
	expect(after(null, 'system', secret, open)).toBeNull();

	// Each change of theirs starts it again; Private again, it goes by what it says.
	expect(after(waits, 'owner', open, open, LATER + 1)).toEqual(kept(null, 'private', null, LATER + 1));
	expect(after(waits, 'owner', open, unread, UNTIL_READ)).toEqual(kept(null, 'private', null, UNTIL_READ));
	expect(after(waits, 'owner', open, secret)).toBeNull();
	expect(after(waits, 'system', open, open, LATER + 1)).toEqual(waits);
});

test("someone else's change during that wait: longer, and theirs to answer for when it opens what was left unreadable", () => {
	const waits = kept(null, 'private', null, LATER);
	expect(after(waits, 'other', open, open, LATER + 1)).toEqual(kept(null, 'private', null, LATER + 1));
	expect(after(waits, 'other', open, secret)).toBeNull();
	const broken = kept(null, 'private', null, UNTIL_READ);
	expect(after(broken, 'other', unread, unread, UNTIL_READ)).toEqual(broken);
	expect(after(broken, 'other', unread, open)).toEqual(kept('hidden', 'private'));
});
