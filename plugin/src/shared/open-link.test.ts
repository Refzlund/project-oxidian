import { describe, expect, test } from 'bun:test'
import { isModifierAlone } from './modifier-keys'
import { linkKind, openLink } from './open-link'

describe('following a link', () => {
	test('a tag searches, an address opens outside, anything else is a note', () => {
		expect(linkKind('#todo')).toBe('tag')
		expect(linkKind('https://example.com')).toBe('external')
		expect(linkKind('mailto:someone@example.com')).toBe('external')
		expect(linkKind('obsidian://open?vault=x')).toBe('external')
		expect(linkKind('Budget 2026')).toBe('note')
		expect(linkKind('Budget#A1:C8')).toBe('note')
		// (A note named with a colon in the middle isn't an address: it doesn't start with a scheme.)
		expect(linkKind('2026: plans')).toBe('note')
	})

	test('only notes reach openLinkText (an address there would be taken as a note’s name)', () => {
		const opened: unknown[][] = []
		const app = { workspace: { openLinkText: (...args: unknown[]) => void opened.push(args) } }
		// (No browser here: a stand-in window that records what opens outside.)
		const outside: string[] = []
		const g = globalThis as { window?: unknown }
		const had = 'window' in g
		const realWindow = g.window
		g.window = { open: (url: string) => void outside.push(url) }
		try {
			openLink(app as never, 'Budget', 'Here.md', true)
			openLink(app as never, 'https://example.com', 'Here.md', false)
			expect(opened).toEqual([['Budget', 'Here.md', true]])
			expect(outside).toEqual(['https://example.com'])
		} finally {
			// (Put back exactly: no `window` at all when there was none, or other files' tests see one.)
			if (had) g.window = realWindow
			else delete g.window
		}
	})
})

test('a modifier alone goes on to the note (Obsidian’s hover-then-Ctrl preview); other keys and clicks don’t', () => {
	const key = (type: string, k: string) => Object.assign(new Event(type), { key: k })
	expect(isModifierAlone(key('keydown', 'Control'))).toBe(true)
	expect(isModifierAlone(key('keyup', 'Meta'))).toBe(true)
	expect(isModifierAlone(key('keydown', 'a'))).toBe(false)
	expect(isModifierAlone(new Event('click'))).toBe(false)
})
