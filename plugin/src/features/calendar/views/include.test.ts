import { describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { feedOf, feedRoot, feedWantsIncludes } from './include'

// A page with the two element helpers Obsidian adds that `feedRoot` uses.
const window = new Window()
const document = window.document as unknown as Document
const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>
proto.createDiv = function (this: HTMLElement, options?: { cls?: string; attr?: Record<string, string> }) {
	const div = this.ownerDocument.createElement('div')
	if (options?.cls) div.className = options.cls
	for (const [k, v] of Object.entries(options?.attr ?? {})) div.setAttribute(k, v)
	this.appendChild(div)
	return div
}
proto.setCssStyles = function (this: HTMLElement, styles: Record<string, string>) {
	Object.assign(this.style, styles)
}

describe('feeds: which calendar views bring in theirs', () => {
	test('the sidebar\'s view brings in its calendars; one brought in inside it never does (one level only)', () => {
		const outerFeed = () => {}
		const outer = feedRoot(document.body, outerFeed, true)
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
		const rules = feedRoot(document.body, () => {})
		expect(feedWantsIncludes(rules.root.createDiv())).toBe(false)
		rules.remove()
		const plain = document.body.createDiv()
		expect(feedOf(plain)).toBeNull()
		expect(feedWantsIncludes(plain)).toBe(false)
		plain.remove()
	})
})
