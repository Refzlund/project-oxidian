import { expect, test } from 'bun:test'
import { boundHere, changedFrom, endSaving, hasHere, letGoHere, missedHere, newerHere, savingHere, tookHere, turnsOf } from './disk-seen'

/** A note bound in two panes, whose file held "a" as both loaded it. */
function bound() {
	const [note, one, two] = [{}, {}, {}]
	expect([boundHere(note, one, 'a'), boundHere(note, two, 'a')]).toEqual([true, true])
	return { note, one, two }
}

test('a save under way is no edit from outside to the other pane, though it has not been told yet that it is in the file', () => {
	const { note, one } = bound()
	savingHere(note, one, 'a b')
	expect(changedFrom(note, 'a b', 'a')).toBe('a b')
})

test('a save that failed is over: the same text, put there by a program later, is an edit', () => {
	const { note, one } = bound()
	savingHere(note, one, 'a b')
	endSaving(note, one)
	expect(changedFrom(note, 'a b', 'a')).toBe('a')
})

test('a change is told from the last text the note has, not from the last one a pane has read', () => {
	const { note, one, two } = bound()
	// (Read by the other pane, which hasn't put it into the note yet.)
	expect(changedFrom(note, 'a b', 'a')).toBe('a')
	expect(changedFrom(note, 'a b c', 'a b')).toBe('a')
	tookHere(note, two, 'a b')
	expect(changedFrom(note, 'a b c', 'a')).toBe('a b')
	expect([newerHere(note, one), newerHere(note, two)]).toEqual([true, false])
})

test('an earlier text put back is a change from the last one', () => {
	const { note, one } = bound()
	tookHere(note, one, 'a b')
	expect(changedFrom(note, 'a', 'a b')).toBe('a b')
})

test('a pane that loaded what the note has not is told so, and what it loaded is a change', () => {
	const [note, one, two] = [{}, {}, {}]
	boundHere(note, one, 'a')
	expect(boundHere(note, two, 'a b')).toBe(false)
	expect([newerHere(note, one), newerHere(note, two)]).toEqual([false, true])
	expect(changedFrom(note, 'a b', 'a b')).toBe('a')
})

test('a change taken in by one pane that went again before the other wrote over it: the other is told what was missed', () => {
	const { note, one, two } = bound()
	tookHere(note, one, 'a b')
	expect(missedHere(note, two, 'a', 'a c')).toBe('a b')
	// (Written over what was taken in, or by the pane that took it in, nothing was.)
	expect(missedHere(note, two, 'a b', 'a c')).toBe(null)
	expect(missedHere(note, one, 'a', 'a c')).toBe(null)
	tookHere(note, two, 'a c')
	expect(missedHere(note, two, 'a c', 'a d')).toBe(null)
})

test('the note let go of by one pane is still known to the other, and known anew by the first after the last', () => {
	const { note, one, two } = bound()
	tookHere(note, one, 'a b')
	letGoHere(note, one)
	expect([hasHere(note, 'a b'), turnsOf(note)]).toEqual([true, 1])
	letGoHere(note, two)
	// (It may have changed a hundred times meanwhile: only what the pane read now counts.)
	expect(boundHere(note, one, 'y')).toBe(true)
	expect(changedFrom(note, 'z', 'y')).toBe('y')
	expect(hasHere(note, 'a b')).toBe(false)
})

test('a save still under way as the last pane lets go is known to the next one', () => {
	const { note, one, two } = bound()
	letGoHere(note, two)
	savingHere(note, one, 'a b')
	letGoHere(note, one)
	expect(boundHere(note, two, 'a')).toBe(true)
	expect(changedFrom(note, 'a b', 'a')).toBe('a b')
	endSaving(note, one)
	expect(hasHere(note, 'a b')).toBe(false)
})
