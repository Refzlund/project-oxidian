import { describe, expect, test } from 'bun:test'
import { embedMarkdown, embedTitle, isSafeVaultLink, isWebSrc, newEmbed, withBlockId, writtenEmbed, zoomOf } from './embed'
import { isElement } from './model'

describe('embeds', () => {
	test('a vault embed written alone is an embed; its alias is its caption', () => {
		expect(writtenEmbed('![[Plans#^a1b2c3]]')).toEqual({ src: 'Plans#^a1b2c3' })
		expect(writtenEmbed('  ![[Folder/Budget|the budget]] \n')).toEqual({ src: 'Folder/Budget', caption: 'the budget' })
		expect(writtenEmbed('![[Plans#Next steps| ]]')).toEqual({ src: 'Plans#Next steps' })
		// A size is no caption.
		expect(writtenEmbed('![[Plans|400]]')).toEqual({ src: 'Plans' })
		expect(writtenEmbed('![[Plans|400x300]]')).toEqual({ src: 'Plans' })
		// A plain link (no "!") stays a link in a text.
		expect(writtenEmbed('[[Plans]]')).toBeNull()
	})

	test('a web address written as an image is an embed with its caption', () => {
		expect(writtenEmbed('![Our launch video](https://www.youtube.com/watch?v=abc)')).toEqual({ src: 'https://www.youtube.com/watch?v=abc', caption: 'Our launch video' })
		expect(writtenEmbed('![](<https://example.com/a page>)')).toBeNull()
		expect(writtenEmbed('![](<https://example.com/page>)')).toEqual({ src: 'https://example.com/page' })
		expect(writtenEmbed('![x](https://en.wikipedia.org/wiki/Foo_(bar))')).toEqual({ src: 'https://en.wikipedia.org/wiki/Foo_(bar)', caption: 'x' })
		// Not a web address, or a plain link.
		expect(writtenEmbed('![x](notes/a.md)')).toBeNull()
		expect(writtenEmbed('[x](https://example.com)')).toBeNull()
	})

	test('pictures, text around the embed and several embeds are not', () => {
		expect(writtenEmbed('![[Photo.png]]')).toBeNull()
		expect(writtenEmbed('![[Photo.JPG|200]]')).toBeNull()
		expect(writtenEmbed('![a](https://example.com/cat.jpg)')).toBeNull()
		expect(writtenEmbed('See ![[Plans]]')).toBeNull()
		expect(writtenEmbed('![[A]] ![[B]]')).toBeNull()
		expect(writtenEmbed('![[]]')).toBeNull()
	})

	test('an embed is written back as typed, its caption included', () => {
		expect(embedMarkdown({ src: 'Plans#^a1' })).toBe('![[Plans#^a1]]')
		expect(embedMarkdown({ src: 'Plans', caption: 'The [plan] | now' })).toBe('![[Plans|The  plan    now]]')
		expect(embedMarkdown({ src: 'https://vimeo.com/1', caption: 'Talk' })).toBe('![Talk](https://vimeo.com/1)')
		expect(embedMarkdown({ src: 'https://vimeo.com/1' })).toBe('![](https://vimeo.com/1)')
		// Round trip.
		for (const md of ['![[Plans|Budget]]', '![Talk](https://vimeo.com/1)']) {
			const read = writtenEmbed(md)!
			expect(embedMarkdown(read)).toBe(md)
		}
	})

	test('a new embed carries its caption only when it has words', () => {
		expect(newEmbed('Plans', { x: 0, y: 0 }, undefined, () => 0.5, ' Hi ').caption).toBe('Hi')
		expect('caption' in newEmbed('Plans', { x: 0, y: 0 }, undefined, () => 0.5, '  ')).toBe(false)
	})

	test('titles name the note and the part shown, or the site', () => {
		expect(embedTitle('Folder/Plans.md#Next#Later')).toBe('Plans › Next › Later')
		expect(embedTitle('Plans#^a1b2')).toBe('Plans › ^a1b2')
		expect(embedTitle('Plans')).toBe('Plans')
		expect(embedTitle('https://www.youtube.com/watch?v=x', 'YouTube')).toBe('YouTube · youtube.com')
		expect(embedTitle('https://example.org/a', 'example.org')).toBe('example.org')
	})

	test('a vault link that would end early and run on as Markdown is not drawn', () => {
		expect(isSafeVaultLink('Plans#^a1b2')).toBe(true)
		expect(isSafeVaultLink('x]] <iframe src=x> [[y')).toBe(false)
		expect(isSafeVaultLink('a|b')).toBe(false)
		expect(isSafeVaultLink('a\nb')).toBe(false)
		expect(isSafeVaultLink('  ')).toBe(false)
	})

	test('a block id goes at a paragraph end, or on its own line with a blank line after', () => {
		expect(withBlockId('One.\n\nTwo.', 4, false, 'ab')).toBe('One. ^ab\n\nTwo.')
		const fence = '```js\nx\n```'
		// Followed straight by text: a blank line keeps the id out of the next paragraph.
		expect(withBlockId(`${fence}\nNext`, fence.length, true, 'ab')).toBe(`${fence}\n\n^ab\n\nNext`)
		expect(withBlockId(`${fence}\n\nNext`, fence.length, true, 'ab')).toBe(`${fence}\n\n^ab\n\nNext`)
		expect(withBlockId(fence, fence.length, true, 'ab')).toBe(`${fence}\n\n^ab`)
	})

	test('only http(s) sources count as websites', () => {
		expect(isWebSrc(' https://a.b ')).toBe(true)
		expect(isWebSrc('javascript:alert(1)')).toBe(false)
		expect(isWebSrc('Plans')).toBe(false)
	})

	test('a new embed is centred where asked and is a valid element', () => {
		const el = newEmbed('Plans', { x: 100, y: 100 }, { w: 200, h: 100 }, () => 0)
		expect(el).toMatchObject({ type: 'embed', x: 0, y: 50, w: 200, h: 100, src: 'Plans' })
		expect(isElement(el)).toBe(true)
		expect(isElement({ ...el, src: 3 })).toBe(false)
	})

	test('only the offered content sizes are used', () => {
		expect(zoomOf({})).toBe(1)
		expect(zoomOf({ zoom: 1.5 })).toBe(1.5)
		expect(zoomOf({ zoom: 7 })).toBe(1)
		expect(zoomOf({ zoom: '2' })).toBe(1)
	})
})
