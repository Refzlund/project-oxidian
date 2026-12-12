import { describe, expect, test } from 'bun:test'
import { DEFAULT_NAMES, type CalEvent } from '@oxidian/calendar'
import type { EventDraft } from '../editor/draft.svelte'
import type { CalendarEntry } from '../host'
import { clickAction, DOUBLE_CLICK_MS, DRAFT_PATH, draftEntry, isDoubleClick, settlesDraft, visibleDraft } from './draft-view'

/** A draft of a new event; `savedAs` once the editor saved it. */
const draftOf = (savedAs?: string): EventDraft => ({ event: { title: 'Coffee' } as CalEvent, replaces: null, ...(savedAs ? { savedAs } : {}) })
/** A view listing no note at all. */
const nothingListed = () => false
/** A view listing only the note at `path`. */
const listedOnly = (path: string) => (p: string) => p === path

describe('whether a view draws the draft', () => {
	test('the draft of an editor still open is always drawn', () => {
		const draft = draftOf()
		expect(visibleDraft(draft, null, () => true)).toBe(draft)
		expect(visibleDraft(null, null, nothingListed)).toBeNull()
	})

	test('the draft of a saved event stands in until the view lists its note, never drawn beside it', () => {
		const draft = draftOf('Calendar/Coffee.md')
		expect(visibleDraft(draft, null, nothingListed)).toBe(draft)
		expect(visibleDraft(draft, null, listedOnly('Calendar/Coffee.md'))).toBeNull()
		expect(visibleDraft(draft, null, listedOnly('Calendar/Tea.md'))).toBe(draft)
	})

	test('once the view is done with a saved draft it stays hidden, also when the note leaves (Undo)', () => {
		const draft = draftOf('Calendar/Coffee.md')
		expect(visibleDraft(draft, draft, nothingListed)).toBeNull()
		// Done with an OLDER saved draft only: this one is still drawn.
		expect(visibleDraft(draft, draftOf('Calendar/Coffee.md'), nothingListed)).toBe(draft)
	})

	test('a data update settles a saved draft when it lists the note, or when the cache has the note and the view still leaves it out', () => {
		const saved = draftOf('Calendar/Coffee.md')
		// The cache has not read the new note yet: the draft is what stands in for it.
		expect(settlesDraft(saved, false, false)).toBe(false)
		expect(settlesDraft(saved, true, false)).toBe(true)
		// Read, and still not in this view's results: the view's filters leave it out.
		expect(settlesDraft(saved, false, true)).toBe(true)
		// An editor still open is never settled.
		expect(settlesDraft(draftOf(), true, true)).toBe(false)
		expect(settlesDraft(null, true, true)).toBe(false)
	})
})

describe('the entry the draft is drawn as', () => {
	test('an edited event keeps the Colour by colour this view gives the note it stands in for; a new one has none', () => {
		const draft = { ...draftOf(), replaces: 'Calendar/Lunch.md' }
		const lunch = { file: { path: 'Calendar/Lunch.md' }, colorValue: 'Work' } as CalendarEntry
		const entry = draftEntry(draft, lunch, DEFAULT_NAMES)
		expect(entry.colorValue).toBe('Work')
		expect(entry.file.path).toBe(DRAFT_PATH)
		expect(entry.event).toBe(draft.event)
		expect(draftEntry(draftOf(), undefined, DEFAULT_NAMES).colorValue).toBeNull()
	})
})

describe('a click on an event', () => {
	test('the draft does nothing; a note opens with Ctrl/Cmd and is previewed without', () => {
		expect(clickAction(true, false)).toBe('nothing')
		expect(clickAction(true, true)).toBe('nothing')
		expect(clickAction(false, true)).toBe('open')
		expect(clickAction(false, false)).toBe('preview')
	})

	test('a double click opens the note; the draft still does nothing', () => {
		expect(clickAction(false, false, true)).toBe('open')
		expect(clickAction(true, false, true)).toBe('nothing')
	})

	test('a double click is two clicks on the same occurrence, close together', () => {
		const first = { key: 'a.md|2026-12-12', at: 1000 }
		expect(isDoubleClick(null, first)).toBe(false)
		expect(isDoubleClick(first, { key: first.key, at: 1000 + DOUBLE_CLICK_MS })).toBe(true)
		expect(isDoubleClick(first, { key: first.key, at: 1001 + DOUBLE_CLICK_MS })).toBe(false)
		// Another occurrence of the same note is another event.
		expect(isDoubleClick(first, { key: 'a.md|2026-12-13', at: 1100 })).toBe(false)
		// A clock that went backwards (a new view) is not a double click.
		expect(isDoubleClick(first, { key: first.key, at: 900 })).toBe(false)
	})
})
