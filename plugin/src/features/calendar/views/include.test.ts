import { describe, expect, test } from 'bun:test'
// The shared page, with the element helpers Obsidian adds that `feedRoot` uses (`createDiv`, `setCssStyles`).
// → GOTCHA: not stand-ins of this file's own on a `new Window()`: happy-dom's prototypes are shared by every
//   page in the process, and its `createDiv` (no `text`, `cls` arrays joined with commas) replaced the shared
//   one for every later file in the full suite, breaking twelve PDF tests (see `obsidian-dom.ts`).
import { doc } from '../../../testing/obsidian-dom'
import { feedOf, feedRoot, feedWantsIncludes } from './include'

describe('feeds: which calendar views bring in theirs', () => {
	test('the sidebar\'s view brings in its calendars; one brought in inside it never does (one level only)', () => {
		const outerFeed = () => {}
		const outer = feedRoot(doc.body, outerFeed, true)
		const sidebarView = outer.root.createDiv()
		expect(feedOf(sidebarView)).toBe(outerFeed)
		expect(feedWantsIncludes(sidebarView)).toBe(true)

		// A brought-in calendar runs in its own feed element inside the sidebar's view.
		const innerFeed = () => {}
		const inner = feedRoot(sidebarView, innerFeed)
		const broughtIn = inner.root.createDiv()
		expect(feedOf(broughtIn)).toBe(innerFeed)
		expect(feedWantsIncludes(broughtIn)).toBe(false)
		outer.remove()
	})

	test('a view run for its reminder rules brings in nothing; an ordinary view is not fed', () => {
		const rules = feedRoot(doc.body, () => {})
		expect(feedWantsIncludes(rules.root.createDiv())).toBe(false)
		rules.remove()
		const plain = doc.body.createDiv()
		expect(feedOf(plain)).toBeNull()
		expect(feedWantsIncludes(plain)).toBe(false)
		plain.remove()
	})
})
