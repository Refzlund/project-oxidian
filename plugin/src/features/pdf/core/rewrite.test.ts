import { describe, expect, test } from 'bun:test'
import { findPdfLinks, linkText, parseTarget } from './link'
import { makeRemap, remapFromOrder } from './remap'
import { applyEdits, codeRanges, invertEdits, linkpathMatcher, remapSubpath, rewriteJsonLinks, rewriteMarkdownLinks, type LinkRemap } from './rewrite'

/** A small seeded random source, so property loops are repeatable. */
function seeded(seed: number) {
	return () => {
		seed = (seed + 0x6d2b79f5) | 0
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

/** Six pages; page 2 deleted, page 6 moved to the front: 1→2, 2→✗, 3→3, 4→4, 5→5, 6→1. */
const remap: LinkRemap = { pages: makeRemap(6, [{ op: 'delete', at: 2 }, { op: 'move', from: 5, to: 1 }]).pages }

describe('remapSubpath', () => {
	test('every page form', () => {
		expect(remap.pages).toEqual([2, null, 3, 4, 5, 1])
		expect(remapSubpath('#page=1', remap)).toEqual({ subpath: '#page=2', status: 'changed' })
		expect(remapSubpath('#page=3-5', remap)).toEqual({ subpath: '#page=3-5', status: 'unchanged' })
		expect(remapSubpath('#page=4-6', remap)).toEqual({ subpath: '#page=4-5,1', status: 'changed' })
		expect(remapSubpath('#page=1,3,5-6', remap)).toEqual({ subpath: '#page=2-3,5,1', status: 'changed' })
		expect(remapSubpath('#page=5&to=6', remap)).toEqual({ subpath: '#page=5,1', status: 'changed' })
		expect(remapSubpath('#page=3&to=4', remap)).toEqual({ subpath: '#page=3&to=4', status: 'unchanged' })
		expect(remapSubpath('#page=1&to=1', remap)).toEqual({ subpath: '#page=2', status: 'changed' })
	})

	test('a run stays in the fallback form when it still is one', () => {
		const shifted: LinkRemap = { pages: [2, 3, 4] }
		expect(remapSubpath('#page=1&to=3', shifted)).toEqual({ subpath: '#page=2&to=4', status: 'changed' })
		expect(remapSubpath('#to=3&x=1&page=1', shifted)).toEqual({ subpath: '#to=4&x=1&page=2', status: 'changed' })
	})

	test('everything else in the subpath stays as written, rect included', () => {
		expect(remapSubpath('#page=6&selection=1,2,3,4&color=yellow&zoom=150&id=h1', remap).subpath).toBe('#page=1&selection=1,2,3,4&color=yellow&zoom=150&id=h1')
		expect(remapSubpath('#page=6&rect=72,300,410,460', remap).subpath).toBe('#page=1&rect=72,300,410,460')
		expect(remapSubpath('#rect=1,2,3,4&page=6', remap).subpath).toBe('#rect=1,2,3,4&page=1')
		// An unreadable `page=` before the real one is kept; the readable one moves.
		expect(remapSubpath('#page=x&page=6', remap).subpath).toBe('#page=x&page=1')
	})

	test('deleted, partly deleted, unknown pages, no page', () => {
		expect(remapSubpath('#page=2&id=h1', remap)).toEqual({ subpath: '#page=2&id=h1', status: 'deleted' })
		expect(remapSubpath('#page=1-3', remap)).toEqual({ subpath: '#page=2-3', status: 'partly-deleted' })
		expect(remapSubpath('#page=9', remap).status).toBe('unchanged')
		expect(remapSubpath('#id=b1', remap).status).toBe('unchanged')
		expect(remapSubpath('', remap).status).toBe('unchanged')
	})

	test('split into other files: the first page decides the file', () => {
		const split: LinkRemap = { pages: [1, 2, 1, 2], files: [null, null, 'Paper (2).pdf', 'Paper (2).pdf'] }
		expect(remapSubpath('#page=3', split)).toEqual({ subpath: '#page=1', file: 'Paper (2).pdf', status: 'changed' })
		expect(remapSubpath('#page=3-4', split)).toEqual({ subpath: '#page=1-2', file: 'Paper (2).pdf', status: 'changed' })
		expect(remapSubpath('#page=2-3', split)).toEqual({ subpath: '#page=2', status: 'split' })
	})

	test('the PDF going away: a link with no page follows it to where its first page went', () => {
		const merged: LinkRemap = { pages: [3, 4], files: ['Both.pdf', 'Both.pdf'], wholeFile: 'Both.pdf' }
		expect(remapSubpath('', merged)).toEqual({ subpath: '', file: 'Both.pdf', status: 'changed' })
		expect(remapSubpath('#id=b1', merged)).toEqual({ subpath: '#id=b1', file: 'Both.pdf', status: 'changed' })
		// Split into parts: it can name only one of them, so it is listed.
		const split: LinkRemap = { pages: [1, 1], files: ['Paper (part 1).pdf', 'Paper (part 2).pdf'], wholeFile: 'Paper (part 1).pdf' }
		expect(remapSubpath('', split)).toEqual({ subpath: '', file: 'Paper (part 1).pdf', status: 'split' })
		expect(rewriteMarkdownLinks('[[Paper.pdf]] ![[Paper.pdf|x]] [p](Paper.pdf)', 'Paper.pdf', merged).text).toBe('[[Both.pdf]] ![[Both.pdf|x]] [p](Both.pdf)')
	})

	test('a percent-encoded page value in a Markdown link', () => {
		expect(remapSubpath('#page=4%2C6', remap).subpath).toBe('#page=4,1')
	})
})

describe('rewriteMarkdownLinks', () => {
	const note = [
		'---',
		'source: "[[Paper.pdf#page=6]]"',
		'---',
		'See [[Paper.pdf#page=6|the end]] and ![[Papers/Paper.pdf#page=4-6&height=400]].',
		'| a | [[Paper.pdf#page=1\\|p. 1]] |',
		'[md](Paper.pdf#page=6&rect=1,2,3,4) ![x](<Paper.pdf#page=1>) [y](../Papers/Paper.pdf#page=3)',
		'Gone: [[Paper.pdf#page=2]]. Whole: [[Paper.pdf]] and [[Paper.pdf#id=h1]].',
		'Other: [[Other.pdf#page=6]] [[Paper#page=6]]',
		'`[[Paper.pdf#page=6]]`',
		'```',
		'[[Paper.pdf#page=6]]',
		'```'
	].join('\n')

	test('rewrites every form, keeps aliases, tables, brackets; leaves code, other files and deleted pages', () => {
		const result = rewriteMarkdownLinks(note, 'Papers/Paper.pdf', remap)
		expect(result.text).toBe(
			[
				'---',
				'source: "[[Paper.pdf#page=1]]"',
				'---',
				'See [[Paper.pdf#page=1|the end]] and ![[Papers/Paper.pdf#page=4-5,1&height=400]].',
				// Page 1 is page 2 now; the alias is the user's and stays.
				'| a | [[Paper.pdf#page=2\\|p. 1]] |',
				'[md](Paper.pdf#page=1&rect=1,2,3,4) ![x](<Paper.pdf#page=2>) [y](../Papers/Paper.pdf#page=3)',
				'Gone: [[Paper.pdf#page=2]]. Whole: [[Paper.pdf]] and [[Paper.pdf#id=h1]].',
				'Other: [[Other.pdf#page=6]] [[Paper#page=6]]',
				'`[[Paper.pdf#page=6]]`',
				'```',
				'[[Paper.pdf#page=6]]',
				'```'
			].join('\n')
		)
		expect(result.problems).toEqual([{ from: note.indexOf('[[Paper.pdf#page=2]]'), to: note.indexOf('[[Paper.pdf#page=2]]') + 20, text: '[[Paper.pdf#page=2]]', status: 'deleted' }])
		expect(result.edits).toHaveLength(6)
	})

	test('undo puts every link back', () => {
		const result = rewriteMarkdownLinks(note, 'Papers/Paper.pdf', remap)
		const undone = applyEdits(result.text, invertEdits(result.edits))
		expect(undone.text).toBe(note)
		expect(undone.skipped).toEqual([])
	})

	test('undo after the note changed around the links, and when a link itself was edited since', () => {
		const result = rewriteMarkdownLinks(note, 'Papers/Paper.pdf', remap)
		// The user writes a line at the top and edits one rewritten link by hand.
		const edited = 'A new first line.\n' + result.text.replace('[[Paper.pdf#page=1|the end]]', '[[Paper.pdf#page=1|my end]]')
		const undone = applyEdits(edited, invertEdits(result.edits))
		expect(undone.skipped.map((e) => e.original)).toEqual(['[[Paper.pdf#page=1|the end]]'])
		expect(undone.text).toBe('A new first line.\n' + note.replace('[[Paper.pdf#page=6|the end]]', '[[Paper.pdf#page=1|my end]]'))
	})

	test('split: links move to the new file, written as each form writes paths', () => {
		const split: LinkRemap = { pages: [1, 1], files: [null, 'Papers/Paper (part 2).pdf'] }
		const text = '[[Paper.pdf#page=2|two]] [x](Paper.pdf#page=2) [y](<Paper.pdf#page=2>) [[Paper.pdf#page=1-2]]'
		const result = rewriteMarkdownLinks(text, 'Paper.pdf', split)
		expect(result.text).toBe('[[Papers/Paper (part 2).pdf#page=1|two]] [x](Papers/Paper%20%28part%202%29.pdf#page=1) [y](<Papers/Paper (part 2).pdf#page=1>) [[Paper.pdf#page=1]]')
		expect(result.problems.map((p) => p.status)).toEqual(['split'])
		expect(findPdfLinks(result.text)[1].pdf.linkpath).toBe('Papers/Paper (part 2).pdf')
	})

	test('a Markdown link whose text holds an escaped bracket keeps its closing parenthesis', () => {
		expect(rewriteMarkdownLinks('[a\\](b](Paper.pdf#page=6) end', 'Paper.pdf', remap).text).toBe('[a\\](b](Paper.pdf#page=1) end')
	})

	test('a custom test for which links name the PDF', () => {
		const result = rewriteMarkdownLinks('[[A.pdf#page=6]] [[B.pdf#page=6]]', (path) => path === 'B.pdf', remap)
		expect(result.text).toBe('[[A.pdf#page=6]] [[B.pdf#page=1]]')
	})

	test('property: links land on the mapped pages, undo restores the text exactly, nothing else changes', () => {
		const random = seeded(43)
		for (let round = 0; round < 300; round++) {
			const count = 2 + Math.floor(random() * 8)
			// A random new order: pages shuffled, some deleted, some new pages inserted.
			const order: (number | null)[] = Array.from({ length: count }, (_, i) => i + 1)
				.filter(() => random() > 0.25)
				.sort(() => random() - 0.5)
			if (random() < 0.5) order.splice(Math.floor(random() * (order.length + 1)), 0, null)
			const table = remapFromOrder(count, order)
			const pieces: string[] = []
			const links: { page: number }[] = []
			for (let i = 0; i < 8; i++) {
				const page = 1 + Math.floor(random() * count)
				links.push({ page })
				pieces.push(random() < 0.5 ? `words ${i} ` : 'x\n', linkText(random() < 0.5 ? 'Paper.pdf' : 'Dir/Paper.pdf', { page, id: `h${i}` }, random() < 0.5 ? `alias ${i}` : undefined, { embed: random() < 0.3 }))
			}
			const text = pieces.join(' ')
			const result = rewriteMarkdownLinks(text, 'Dir/Paper.pdf', { pages: table })
			const after = findPdfLinks(result.text)
			after.forEach((link, i) => {
				const moved = table[links[i].page - 1]
				expect(parseTarget(link.subpath).page).toBe(moved ?? links[i].page)
				// Other parameters and aliases are untouched.
				expect(parseTarget(link.subpath).id).toBe(`h${i}`)
			})
			expect(result.problems).toHaveLength(links.filter((l) => table[l.page - 1] === null).length)
			expect(applyEdits(result.text, invertEdits(result.edits)).text).toBe(text)
			// Outside the links, the text is the same.
			const strip = (t: string) => t.replace(/!?\[\[[^\]]*\]\]/g, '')
			expect(strip(result.text)).toBe(strip(text))
		}
	})
})

describe('rewriteJsonLinks', () => {
	test('a drawing element and a companion comment, only the changed strings rewritten', () => {
		const line = '{"id":"p1","type":"pdf","link":"![[Paper.pdf#page=6&rect=1,2,3,4]]","x":1.50}'
		const result = rewriteJsonLinks(line, 'Paper.pdf', remap)
		expect(result.text).toBe('{"id":"p1","type":"pdf","link":"![[Paper.pdf#page=1&rect=1,2,3,4]]","x":1.50}')
		const comment = '{"id":"c1","type":"comment","text":"Compare [[Paper.pdf#page=2]] and [x](Paper.pdf#page=6) \\u00e6","time":"t"}'
		const out = rewriteJsonLinks(comment, 'Paper.pdf', remap)
		expect(JSON.parse(out.text).text).toBe('Compare [[Paper.pdf#page=2]] and [x](Paper.pdf#page=1) æ')
		expect(out.problems.map((p) => p.status)).toEqual(['deleted'])
		expect(applyEdits(out.text, invertEdits(out.edits)).text).toBe(comment)
	})

	test('keeps section markers escaped and skips strings it cannot read', () => {
		const out = rewriteJsonLinks('{"text":"<!-- x [[Paper.pdf#page=6]]","bad":"\\x [[Paper.pdf#page=6]]"}', 'Paper.pdf', remap)
		expect(out.text).toBe('{"text":"\\u003c!-- x [[Paper.pdf#page=1]]","bad":"\\x [[Paper.pdf#page=6]]"}')
	})
})

describe('helpers', () => {
	test('linkpathMatcher', () => {
		const names = linkpathMatcher('Papers/Physics/Paper.pdf')
		for (const yes of ['Paper.pdf', 'paper.PDF', 'Physics/Paper.pdf', 'Papers/Physics/Paper.pdf', '/Papers/Physics/Paper.pdf', './Paper.pdf', '../Physics/Paper.pdf']) expect(names(yes)).toBe(true)
		for (const no of ['Other.pdf', 'aper.pdf', 'X/Paper.pdf', '']) expect(names(no)).toBe(false)
	})

	test('codeRanges: a backtick line with a backtick in its info string is not a fence', () => {
		const text = '```a`b\n[[Paper.pdf#page=6]]'
		expect(rewriteMarkdownLinks(text, 'Paper.pdf', remap).text).toBe('```a`b\n[[Paper.pdf#page=1]]')
	})

	test('codeRanges: fences, inline code, not across paragraphs', () => {
		const text = 'a `b` c\n```js\nx\n```\nd `` e ` f `` g\nh ` i\n\nj ` k'
		const ranges = codeRanges(text).map(([from, to]) => text.slice(from, to))
		expect(ranges).toEqual(['`b`', '```js\nx\n```', '`` e ` f ``'])
	})

	test('applyEdits finds a moved stretch, and never overlaps two edits', () => {
		const edits = [{ from: 0, to: 3, insert: 'X', original: 'abc' }]
		expect(applyEdits('zzabc', edits)).toMatchObject({ text: 'zzX', skipped: [] })
		expect(applyEdits('zz', edits).skipped).toHaveLength(1)
		const twice = [
			{ from: 0, to: 2, insert: '1', original: 'ab' },
			{ from: 0, to: 2, insert: '2', original: 'ab' }
		]
		expect(applyEdits('ab ab', twice).text).toBe('1 2')
	})
})

describe('selection= after a crop renumbers a page’s text runs', () => {
	// Page 2's runs: the crop hid run 0 (a running header); runs 1–4 are now 0–3. Page 1's are as they were.
	const cropped: LinkRemap = { pages: [1, 2, 3], runs: [undefined, [null, 0, 1, 2, 3]] }

	test('a selection follows its runs, offsets as they were, the rest of the subpath byte for byte', () => {
		expect(remapSubpath('#page=2&selection=2,4,3,9&color=yellow', cropped)).toEqual({ subpath: '#page=2&selection=1,4,2,9&color=yellow', status: 'changed' })
	})

	test('one whose runs the crop hid is left as it was and reported: it now marks other text, or none', () => {
		expect(remapSubpath('#page=2&selection=0,0,1,3', cropped)).toEqual({ subpath: '#page=2&selection=0,0,1,3', status: 'selection-lost' })
		// Its ends still there, but a run between them hidden: what it marks lost text in the middle.
		expect(remapSubpath('#page=2&selection=1,0,3,2', { pages: [1, 2], runs: [undefined, [0, 1, null, 2]] }).status).toBe('selection-lost')
	})

	test('a page whose runs didn’t change, a link with no selection, and a selection past the page’s runs are left alone', () => {
		expect(remapSubpath('#page=1&selection=0,0,0,4', cropped).status).toBe('unchanged')
		expect(remapSubpath('#page=2&rect=1,2,3,4', cropped).status).toBe('unchanged')
		expect(remapSubpath('#page=2&selection=7,0,9,1', cropped).status).toBe('unchanged')
	})

	test('in a note: followed where it can, listed where it can’t, and every other link left as it was', () => {
		const text = 'See [[Paper.pdf#page=2&selection=1,0,1,5|the account]] and [[Paper.pdf#page=2&selection=0,0,0,9]], and [[Paper.pdf#page=2]].'
		const result = rewriteMarkdownLinks(text, 'Paper.pdf', cropped)
		expect(result.text).toBe('See [[Paper.pdf#page=2&selection=0,0,0,5|the account]] and [[Paper.pdf#page=2&selection=0,0,0,9]], and [[Paper.pdf#page=2]].')
		expect(result.problems.map((problem) => [problem.text, problem.status])).toEqual([['[[Paper.pdf#page=2&selection=0,0,0,9]]', 'selection-lost']])
	})
})
