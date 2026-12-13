import { describe, expect, test } from 'bun:test'
import { findPdfLinks, isPageRun, linkText, maxRangePages, parseLinkText, parseTarget, readPageList, safeAlias, scanLinks, writePageList, writeTarget } from './link'
import { embedLayers, type PdfTarget } from './types'

/** A small seeded random source, so property loops are repeatable. */
function seeded(seed: number) {
	return () => {
		seed = (seed + 0x6d2b79f5) | 0
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

describe('every form in the design', () => {
	const forms: [string, PdfTarget][] = [
		['#page=3', { page: 3 }],
		['#page=3&selection=12,0,14,30', { page: 3, selection: [12, 0, 14, 30] }],
		['#page=3&selection=12,0,14,30&id=h1', { page: 3, selection: [12, 0, 14, 30], id: 'h1' }],
		['#page=3&rect=72,300,410,460', { page: 3, rect: [72, 300, 410, 460] }],
		['#page=3-5', { page: 3, pages: [3, 4, 5] }],
		['#id=b1', { id: 'b1' }],
		['#page=3-5&height=400', { page: 3, pages: [3, 4, 5], height: 400 }],
		['#page=3,5,9-11', { page: 3, pages: [3, 5, 9, 10, 11] }],
		['#page=3&annotations=none', { page: 3, annotations: [] }],
		['#page=3&annotations=highlights,bookmarks', { page: 3, annotations: ['highlights', 'bookmarks'] }],
		['#page=1&selection=76,15,76,16&color=yellow', { page: 1, selection: [76, 15, 76, 16], color: 'yellow' }],
		['#page=2&annotation=123R', { page: 2, annotation: '123R' }],
		['#page=2&offset=72,720,1.5', { page: 2, offset: [72, 720, 1.5] }],
		['#page=2&offset=72,720', { page: 2, offset: [72, 720] }],
		['#page=1&rect=-20,30.5,592,822&color=255,208,0', { page: 1, rect: [-20, 30.5, 592, 822], color: '255,208,0' }]
	]
	for (const [subpath, target] of forms) {
		test(subpath, () => {
			expect(parseTarget(subpath)).toEqual(target)
			// Written back byte for byte: Obsidian's and PDF++'s own order.
			expect(writeTarget(target)).toBe(subpath)
		})
	}

	test("the vault's real PDF++ link (+/Untitled.md)", () => {
		const link = parseLinkText('[[Receipt-2368-4940.pdf#page=1&selection=76,15,76,16&color=yellow|p.1]]')
		expect(link).toEqual({
			linkpath: 'Receipt-2368-4940.pdf',
			subpath: '#page=1&selection=76,15,76,16&color=yellow',
			target: { page: 1, selection: [76, 15, 76, 16], color: 'yellow' },
			alias: 'p.1',
			embed: false,
			form: 'wiki'
		})
		expect(linkText(link!.linkpath, link!.target, link!.alias)).toBe('[[Receipt-2368-4940.pdf#page=1&selection=76,15,76,16&color=yellow|p.1]]')
		// Written by hand without the closing brackets, it isn't a link at all.
		expect(parseLinkText('[[Receipt-2368-4940.pdf#page=1&selection=76,15,76,16&color=yellow')).toBeNull()
	})

	test('the quote link from the design', () => {
		const link = parseLinkText('[[Physics.pdf#page=3&selection=12,0,14,30&id=q7|Halliday, *Physics*, p. 3]]')
		expect(link?.target).toEqual({ page: 3, selection: [12, 0, 14, 30], id: 'q7' })
		expect(link?.alias).toBe('Halliday, *Physics*, p. 3')
	})
})

describe('parseTarget keeps what it does not know', () => {
	test('unknown parameters, in order', () => {
		const t = parseTarget('#zoom=150&page=4&view=FitH&search=energy')
		expect(t).toEqual({ page: 4, unknown: [['zoom', '150'], ['view', 'FitH'], ['search', 'energy']] })
		expect(writeTarget(t)).toBe('#page=4&zoom=150&view=FitH&search=energy')
	})

	test('known parameters with values it cannot read', () => {
		for (const [subpath, kept] of [
			['#page=abc', [['page', 'abc']]],
			['#page=0', [['page', '0']]],
			['#page=5-3', [['page', '5-3']]],
			['#page=3-', [['page', '3-']]],
			['#selection=1,2,3', [['selection', '1,2,3']]],
			['#selection=1,2,3,-4', [['selection', '1,2,3,-4']]],
			['#rect=1,2,3,x', [['rect', '1,2,3,x']]],
			['#rect=1,2,3', [['rect', '1,2,3']]],
			['#height=0', [['height', '0']]],
			['#height=-5', [['height', '-5']]],
			['#annotations=highlights,stickers', [['annotations', 'highlights,stickers']]],
			['#annotations=', [['annotations', '']]],
			['#offset=1', [['offset', '1']]],
			['#id=', [['id', '']]]
		] as [string, [string, string][]][]) {
			const t = parseTarget(subpath)
			expect(t.unknown).toEqual(kept)
			expect(writeTarget(t)).toBe(subpath)
		}
	})

	test('a repeated parameter: the first counts, the rest are kept', () => {
		const t = parseTarget('#page=3&page=5&id=a&id=b')
		expect(t.page).toBe(3)
		expect(t.id).toBe('a')
		expect(t.unknown).toEqual([['page', '5'], ['id', 'b']])
	})

	test('a bare parameter is kept with an empty value', () => {
		expect(parseTarget('#page=2&fit').unknown).toEqual([['fit', '']])
	})

	test('empty subpaths and stray ampersands', () => {
		expect(parseTarget('')).toEqual({})
		expect(parseTarget('#')).toEqual({})
		expect(parseTarget('#&&page=2&')).toEqual({ page: 2 })
		expect(writeTarget({})).toBe('')
	})

	test('a range past the limit is not expanded', () => {
		expect(parseTarget(`#page=1-${maxRangePages}`).pages?.length).toBe(maxRangePages)
		expect(parseTarget(`#page=1-${maxRangePages + 1}`).unknown).toEqual([['page', `1-${maxRangePages + 1}`]])
		expect(parseTarget('#page=1-99999999999').page).toBeUndefined()
	})

	test('a one-page range is one page', () => {
		expect(parseTarget('#page=3-3')).toEqual({ page: 3 })
	})

	test('annotation layers are deduplicated, unknown names keep the whole value', () => {
		expect(parseTarget('#annotations=ink,ink').annotations).toEqual(['ink'])
		expect(parseTarget('#annotations=none,ink').unknown).toEqual([['annotations', 'none,ink']])
	})
})

describe('a range as page=3&to=5', () => {
	test('is read', () => {
		expect(parseTarget('#page=3&to=5')).toEqual({ page: 3, pages: [3, 4, 5] })
		expect(parseTarget('#to=5&page=3')).toEqual({ page: 3, pages: [3, 4, 5] })
		expect(parseTarget('#page=3&to=3')).toEqual({ page: 3 })
	})

	test('is written back as the range it means (Obsidian’s own viewer reads `page=3-5` as page 3, as it reads this)', () => {
		expect(writeTarget(parseTarget('#page=3&to=5'))).toBe('#page=3-5')
	})

	test('a to= that cannot apply is kept where it stood', () => {
		expect(parseTarget('#page=5&to=3').unknown).toEqual([['to', '3']])
		expect(parseTarget('#x=1&to=4&y=2').unknown).toEqual([['x', '1'], ['to', '4'], ['y', '2']])
		expect(parseTarget('#page=3,5&to=9').unknown).toEqual([['to', '9']])
		expect(parseTarget('#page=3&to=5&to=7')).toEqual({ page: 3, pages: [3, 4, 5], unknown: [['to', '7']] })
		expect(writeTarget(parseTarget('#x=1&to=4&y=2'))).toBe('#x=1&to=4&y=2')
	})
})

describe('page lists', () => {
	test('read and written', () => {
		expect(readPageList('3,5,9-11')).toEqual([3, 5, 9, 10, 11])
		expect(writePageList([3, 5, 9, 10, 11])).toBe('3,5,9-11')
		expect(writePageList([5, 4, 3])).toBe('5,4,3')
		expect(writePageList([7, 3, 4])).toBe('7,3-4')
		expect(writePageList([3, 3])).toBe('3,3')
		expect(isPageRun([3, 4, 5])).toBe(true)
		expect(isPageRun([3])).toBe(false)
		expect(isPageRun([3, 5])).toBe(false)
	})

	test('property: any list of pages survives a write and a read', () => {
		const random = seeded(11)
		for (let round = 0; round < 1000; round++) {
			const pages = Array.from({ length: 1 + Math.floor(random() * 8) }, () => 1 + Math.floor(random() * 20))
			expect(readPageList(writePageList(pages))).toEqual(pages)
		}
	})
})

describe('property: targets survive a write and a read', () => {
	const random = seeded(3)
	const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)]
	const maybe = () => random() < 0.5
	const num = () => Math.round((random() * 2000 - 500) * 100) / 100

	test('random targets', () => {
		for (let round = 0; round < 2000; round++) {
			const target: PdfTarget = {}
			if (maybe()) {
				const pages = Array.from({ length: 1 + Math.floor(random() * 4) }, () => 1 + Math.floor(random() * 50))
				target.page = pages[0]
				if (pages.length > 1) target.pages = pages
			}
			if (maybe()) target.selection = [0, 1, 2, 3].map(() => Math.floor(random() * 300)) as [number, number, number, number]
			if (maybe()) target.rect = [num(), num(), num(), num()]
			if (maybe()) target.id = pick(['h1', 'q7', 'abc123'])
			if (maybe()) target.annotation = pick(['12R', '7R'])
			if (maybe()) target.offset = maybe() ? [num(), num()] : [num(), num(), Math.abs(num())]
			if (maybe()) target.height = 1 + Math.floor(random() * 900)
			if (maybe()) target.annotations = maybe() ? [] : [...new Set([pick(embedLayers), pick(embedLayers)])]
			if (maybe()) target.color = pick(['yellow', 'red', '255,0,0'])
			if (maybe()) target.unknown = [['zoom', String(Math.floor(random() * 300))], ['view', 'FitH']]
			const written = writeTarget(target)
			expect(parseTarget(written)).toEqual(target)
			// And a written subpath is already in its canonical form.
			expect(writeTarget(parseTarget(written))).toBe(written)
		}
	})
})

describe('linkText', () => {
	test('writes wikilinks and embeds', () => {
		expect(linkText('Paper.pdf', {})).toBe('[[Paper.pdf]]')
		expect(linkText('Paper.pdf', { page: 3 }, 'p. 3')).toBe('[[Paper.pdf#page=3|p. 3]]')
		expect(linkText('Papers/Paper.pdf', { page: 3, pages: [3, 4, 5] }, undefined, { embed: true })).toBe('![[Papers/Paper.pdf#page=3-5]]')
	})

	test('keeps an alias from breaking the link', () => {
		const text = linkText('Paper.pdf', { page: 1 }, 'a]]b\nc')
		expect(text).toBe('[[Paper.pdf#page=1|a))b c]]')
		expect(parseLinkText(text)?.alias).toBe('a))b c')
		// An alias ending in a bracket would otherwise meet the link's own `]]`.
		expect(parseLinkText(linkText('Paper.pdf', { page: 1 }, '[Draft]'))?.alias).toBe('(Draft)')
	})

	test('reads a single bracket inside a wikilink, as Obsidian does', () => {
		expect(parseLinkText('[[Paper.pdf#page=1|see [1] here]]')?.alias).toBe('see [1] here')
	})
})

describe('parseLinkText', () => {
	test('wikilinks, embeds and table-escaped aliases', () => {
		expect(parseLinkText('![[Paper.pdf#page=3-5&height=400]]')).toMatchObject({ embed: true, target: { page: 3, pages: [3, 4, 5], height: 400 } })
		expect(parseLinkText('[[Paper.pdf#page=3\\|p. 3]]')).toMatchObject({ linkpath: 'Paper.pdf', subpath: '#page=3', alias: 'p. 3' })
		expect(parseLinkText('[[Paper.pdf]]')).toMatchObject({ linkpath: 'Paper.pdf', subpath: '', target: {} })
		expect(parseLinkText('  [[Paper.PDF#page=2]]  ')?.target).toEqual({ page: 2 })
	})

	test('Markdown links, encoded and angle-bracketed', () => {
		expect(parseLinkText('[p. 3](Paper.pdf#page=3)')).toMatchObject({ form: 'markdown', linkpath: 'Paper.pdf', alias: 'p. 3', target: { page: 3 } })
		expect(parseLinkText('![x](My%20Paper.pdf#page=3&rect=1%2C2%2C3%2C4)')).toMatchObject({
			embed: true,
			linkpath: 'My Paper.pdf',
			target: { page: 3, rect: [1, 2, 3, 4] }
		})
		expect(parseLinkText('[x](<My Paper.pdf#page=2>)')).toMatchObject({ linkpath: 'My Paper.pdf', target: { page: 2 } })
		expect(parseLinkText('[x](Paper.pdf#page=2 "title")')?.target).toEqual({ page: 2 })
		expect(parseLinkText('[x](100%.pdf)')?.linkpath).toBe('100%.pdf')
	})

	test('is null for anything that is not one link to a PDF', () => {
		for (const text of ['', 'Paper.pdf#page=3', '[[Note#Heading]]', '[x](Note.md)', '[[a.pdf]] and more', 'text [[a.pdf]]', '[[a.pdf', '[x](https://example.com/a.pdf/view)']) {
			expect(parseLinkText(text)).toBeNull()
		}
	})
})

describe('scanning a text for links', () => {
	test('finds every link with offsets, PDF or not', () => {
		const text = 'See [[A.pdf#page=2|two]], ![[B.pdf#page=1-2]] and [m](C.pdf#page=4) or [[Note]].'
		const links = scanLinks(text)
		expect(links.map((l) => text.slice(l.from, l.to))).toEqual(['[[A.pdf#page=2|two]]', '![[B.pdf#page=1-2]]', '[m](C.pdf#page=4)', '[[Note]]'])
		expect(findPdfLinks(text).map((l) => l.pdf.linkpath)).toEqual(['A.pdf', 'B.pdf', 'C.pdf'])
	})

	test('a Markdown-looking link inside a wikilink alias is not reported twice', () => {
		expect(scanLinks('[[A.pdf|see [x](y.pdf)]]')).toHaveLength(1)
	})

	test('nested parentheses in a destination', () => {
		const [link] = scanLinks('[x](Paper (2).pdf#page=1)')
		// A space isn't allowed in a bare destination, so this isn't a link…
		expect(link).toBeUndefined()
		expect(scanLinks('[x](Paper(2).pdf#page=1)')[0]?.linkpath).toBe('Paper(2).pdf')
	})
})

describe("an alias from the PDF's metadata", () => {
	test('is one plain line: a lone carriage return, or any line break, would end the link on paste', () => {
		expect(safeAlias('a\rb')).toBe('a b')
		const hostile = 'T\r<img src="https://example.invalid/b.png">\u2028x\u0085y [z]'
		const link = linkText('Paper.pdf', { page: 1 }, hostile)
		expect(link).toBe('[[Paper.pdf#page=1|T <img src="https://example.invalid/b.png"> x y (z)]]')
		expect(link).not.toMatch(/[\r\n\u2028\u2029\u0085]/)
	})
})
