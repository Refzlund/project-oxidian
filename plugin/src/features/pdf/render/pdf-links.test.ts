import { expect, test } from 'bun:test'
import { linkAt, linksOf, safeUrl } from './pdf-links'

test('only web and mail addresses may be opened', () => {
	expect(safeUrl('https://example.org/a?b=1')).toBe('https://example.org/a?b=1')
	expect(safeUrl('http://example.org')).toBe('http://example.org/')
	expect(safeUrl('mailto:someone@example.org')).toBe('mailto:someone@example.org')
	for (const bad of ['javascript:alert(1)', 'JavaScript:alert(1)', 'file:///C:/Windows/system32/calc.exe', 'smb://host/share', 'data:text/html,hi', 'app://obsidian.md/x', 'relative/path', ''])
		expect(safeUrl(bad)).toBeNull()
})

test("a page's links become hit areas: addresses checked, internal destinations kept, other annotations left out", () => {
	const links = linksOf([
		{ subtype: 'Link', rect: [72, 700, 200, 712], url: 'https://example.org/' },
		{ subtype: 'Link', rect: [300, 50, 100, 40], dest: 'chapter2' },
		// PDF.js keeps addresses it won't show in `unsafeUrl` only.
		{ subtype: 'Link', rect: [0, 0, 10, 10], unsafeUrl: 'javascript:alert(1)' },
		{ subtype: 'Highlight', rect: [0, 0, 10, 10] },
		{ subtype: 'Link', rect: [0, 0, 10, 10] }
	])
	expect(links).toEqual([
		{ rect: [72, 700, 200, 712], target: { kind: 'url', url: 'https://example.org/' } },
		{ rect: [100, 40, 300, 50], target: { kind: 'dest', dest: 'chapter2' } },
		{ rect: [0, 0, 10, 10], target: { kind: 'refused', url: 'javascript:alert(1)' } }
	])
	expect(linkAt(links, 150, 705)?.target).toEqual({ kind: 'url', url: 'https://example.org/' })
	expect(linkAt(links, 5, 5)?.target.kind).toBe('refused')
	expect(linkAt(links, 400, 400)).toBeNull()
})
