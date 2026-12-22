import { describe, expect, test } from 'bun:test'
import { merge3 } from '@oxidian/content'
import { annotationLine, emptyCompanion, readCompanionNote, writeCompanionNote } from './companion'
import { makeRemap, recordRemap } from './remap'
import { companionNoteMerge } from './note-merge'
import type { Annotation, Companion } from './types'

/*
	Sync's merge of a companion note no editor holds, on real companion-note texts: written by the same writer the
	store uses, with the person's own text and a comments section around the block, as sync would find them.
*/

const highlight = (id: string, page: number, color = 'yellow'): Annotation => ({
	id,
	type: 'highlight',
	page,
	map: 0,
	color,
	quads: [[72, 600, 300, 612]],
	quote: { exact: `words of ${id}`, prefix: '', suffix: '' }
})

/** A companion holding these annotations, in a five-page PDF's numbering. */
const companion = (...annotations: Annotation[]): Companion => ({ ...emptyCompanion(), header: { version: 1, pageMap: 0, remaps: [], pages: 5 }, annotations })

/** The person's own text around the block: a line above, and a comments section below the text section. */
const around = '---\noxidian-pdf: "[[Paper.pdf]]"\ntags: [reading]\n---\nMy summary of the paper.\n\n```oxidian-pdf\n{"version":1}\n```\n\n<!-- oxidian-comments -->\n- [c1] Arthur: check page 2\n<!-- /oxidian-comments -->\n'

/** The note as the store writes it, around the person's text. */
const note = (c: Companion, text = around) => writeCompanionNote(text, c, 'Paper.pdf')

/** The ids in a merged note's block, in order. */
const ids = (text: string) => readCompanionNote(text).companion.annotations.map((a) => a.id)

const base = note(companion(highlight('h1', 1), highlight('h2', 2)))

describe('other versions of an annotation in a note merged for sync', () => {
	/** A note with a second line for `h1` after `h2`, as two devices changing it at once leave, or a line pasted by hand. */
	const other = annotationLine(highlight('h1', 1, 'red'))
	const withOther = (text: string) => text.replace(/(\{"id":"h2".*)/, `$1\n${other}`)

	test('one in sync’s document stays there as the disk’s own change is merged in, unless that changed the annotation', () => {
		const doc = withOther(note(companion(highlight('h1', 1), highlight('h2', 2), highlight('h4', 4))))
		const drawn = companionNoteMerge(base, note(companion(highlight('h1', 1), highlight('h2', 2), highlight('h3', 3))), doc)!
		expect(ids(drawn).sort()).toEqual(['h1', 'h2', 'h3', 'h4'])
		expect(drawn).toContain(other)
		const recoloured = companionNoteMerge(base, note(companion(highlight('h1', 1, 'blue'), highlight('h2', 2))), doc)!
		expect(readCompanionNote(recoloured).companion.annotations.find((a) => a.id === 'h1')).toMatchObject({ color: 'blue' })
		expect(recoloured).not.toContain(other)
	})

	test('one added on the disk is left to the merge line by line, which keeps it', () => {
		expect(companionNoteMerge(base, withOther(base), note(companion(highlight('h1', 1), highlight('h2', 2), highlight('h4', 4))))).toBe(null)
	})
})

describe('a companion note merged for sync', () => {
	test('an annotation added on each side: both kept, and the text section lists both', () => {
		const disk = note(companion(highlight('h1', 1), highlight('h2', 2), highlight('h3', 3)))
		const doc = note(companion(highlight('h1', 1), highlight('h2', 2), highlight('h4', 4)))
		// (The premise: line by line, the two added lines clash, and one side would go to a conflict copy.)
		expect(merge3(base, disk, doc)).toEqual({ conflict: true })

		const merged = companionNoteMerge(base, disk, doc)!
		expect(ids(merged).sort()).toEqual(['h1', 'h2', 'h3', 'h4'])
		// Written as the store writes it: what the store reads back next is this very note.
		expect(merged).toBe(note(readCompanionNote(merged).companion))
		expect(merged).toContain('> words of h3')
		expect(merged).toContain('> words of h4')
		// The person's text and the comments section are kept as they were.
		expect(merged).toContain('My summary of the paper.\n')
		expect(merged).toContain('- [c1] Arthur: check page 2')
		expect(merged).toContain('tags: [reading]')
	})

	test('a drawing element locked on one side and linked on the other: both kept', () => {
		const box = { id: 'r1', type: 'rectangle', page: 1, map: 0, x: 100, y: 100, w: 50, h: 40 } as Annotation
		const start = note(companion(highlight('h1', 1), box))
		const disk = note(companion(highlight('h1', 1), { ...box, locked: true } as Annotation))
		const doc = note(companion(highlight('h1', 1), { ...box, linkTo: 'h1' } as Annotation))
		const merged = companionNoteMerge(start, disk, doc)!
		expect(readCompanionNote(merged).companion.annotations.find((a) => a.id === 'r1')).toEqual({ ...box, locked: true, linkTo: 'h1' } as Annotation)
	})

	test('deleted on one side and edited on the other: the edit is kept, whichever side made it', () => {
		const deleted = note(companion(highlight('h1', 1)))
		const edited = note(companion(highlight('h1', 1), highlight('h2', 2, 'green')))
		for (const [disk, doc] of [
			[deleted, edited],
			[edited, deleted]
		]) {
			const merged = readCompanionNote(companionNoteMerge(base, disk, doc)!).companion
			expect(merged.annotations.map((a) => a.id)).toEqual(['h1', 'h2'])
			expect((merged.annotations[1] as { color: string }).color).toBe('green')
		}
	})

	test('deleted on one side and left alone on the other: gone, and gone from the text section', () => {
		const merged = companionNoteMerge(base, note(companion(highlight('h1', 1))), note(companion(highlight('h1', 1), highlight('h2', 2)), around.replace('My summary', 'My short summary')))!
		expect(ids(merged)).toEqual(['h1'])
		expect(merged).not.toContain('words of h2')
		// The other side's change to the person's text, made at the same time, merged line by line.
		expect(merged).toContain('My short summary of the paper.')
	})

	test('a field both sides changed keeps this device’s (the disk’s), as the open PDF keeps its unsaved one', () => {
		const disk = note(companion(highlight('h1', 1, 'red'), highlight('h2', 2)))
		const doc = note(companion(highlight('h1', 1, 'blue'), highlight('h2', 2)))
		expect((readCompanionNote(companionNoteMerge(base, disk, doc)!).companion.annotations[0] as { color: string }).color).toBe('red')
	})

	test('a part note renumbered on both sides gives null, as its main note does; renumbered on one, it merges', () => {
		/** Part `51-100` in numbering `pageMap`, its highlights on these pages, as the store writes a part. */
		const part = (pageMap: number, pages: Record<string, number>) =>
			writeCompanionNote(null, { ...emptyCompanion(), header: { version: 1, pageMap, remaps: [], part: '51-100' }, annotations: Object.entries(pages).map(([id, page]) => ({ ...highlight(id, page), map: pageMap })) }, 'Paper.pdf')
		const before = part(0, { a: 60, b: 70, c: 80 })
		// This device deleted page 1; the other put a page in at 1.
		const deleted = part(1, { a: 59, b: 69, c: 79 })
		const inserted = part(1, { a: 61, b: 71, c: 81 })
		// (The premise: line by line the two clash, so sync keeps the other device's at the path, as for the main note.)
		expect(merge3(before, deleted, inserted)).toEqual({ conflict: true })
		expect(companionNoteMerge(before, deleted, inserted)).toBeNull()

		// Only this device renumbered; the other added a highlight: merged, nothing lost.
		const added = part(0, { a: 60, b: 70, c: 80, d: 90 })
		const merged = companionNoteMerge(before, deleted, added)!
		expect(ids(merged).sort()).toEqual(['a', 'b', 'c', 'd'])
		expect(readCompanionNote(merged).companion.header.part).toBe('51-100')
	})

	test('the companion is the first block; a second (a write into a placeholder, below the server’s text) stays as it is', () => {
		// What sync's disk holds after the store wrote into the note's placeholder: the server's note, then the write.
		const written = '\n```oxidian-pdf\n{"version":1,"pageMap":0,"remaps":[]}\n{"id":"w1","type":"bookmark","page":1,"map":0,"y":10,"name":"Written"}\n```\n'
		const disk = base + written
		const doc = note(companion(highlight('h1', 1), highlight('h2', 2), highlight('h4', 4)))
		const merged = companionNoteMerge(base, disk, doc)!
		expect(ids(merged)).toEqual(['h1', 'h2', 'h4'])
		expect(merged.endsWith(written)).toBe(true)
		expect(merged).not.toContain('words of w1')
	})

	test('a note only one side changed is that side exactly, not written again', () => {
		// A block as a hand or another version wrote it: blank lines, keys in another order, long decimals.
		const loose = base.replace('{"id":"h1"', '\n{"color":"yellow","id":"h1"').replace('72,600', '72.123456,600')
		expect(companionNoteMerge(base, base, loose)).toBe(loose)
		expect(companionNoteMerge(base, loose, base)).toBe(loose)
		expect(companionNoteMerge(base, loose, loose)).toBe(loose)
	})

	test('a side it can’t take apart gives null, so sync merges line by line', () => {
		const disk = note(companion(highlight('h1', 1), highlight('h2', 2), highlight('h3', 3)))
		// Sync's placeholder of the note: its frontmatter alone.
		const placeholder = '---\noxidian-pdf: "[[Paper.pdf]]"\ntags: [reading]\n---\n'
		expect(companionNoteMerge(base, disk, placeholder)).toBeNull()
		expect(companionNoteMerge(placeholder, disk, base)).toBeNull()
		// A block cut short (no closing fence): what the store would write back is its own business, not a merge's.
		const cut = base.slice(0, base.indexOf('\n```\n') + 1)
		expect(companionNoteMerge(base, disk, cut)).toBeNull()
		// The block moved by hand on both sides, to different places far apart: each side's move adds it once, and
		// line by line the two moves don't clash.
		const block = '```oxidian-pdf\n{"version":1,"pageMap":0,"remaps":[]}\n```'
		const plain = `---\noxidian-pdf: "[[Paper.pdf]]"\n---\nTop.\n\nOne.\n\nTwo.\n\n${block}\n\nThree.\n\nFour.\n\nEnd.\n`
		const below = plain.replace(`${block}\n\n`, '').replace('End.\n', `End.\n\n${block}\n`)
		const above = plain.replace(`${block}\n\n`, '').replace('Top.\n', `${block}\nTop.\n`)
		expect(merge3(plain, below, above)).toHaveProperty('text')
		expect(companionNoteMerge(plain, below, above)).toBeNull()
		// The same for its text section, moved on both sides to different places after the block.
		const section = '<!-- oxidian-pdf-text -->\n<!-- /oxidian-pdf-text -->'
		const sectioned = plain.replace(`${block}\n\n`, `${block}\n\n${section}\n\nA.\n\nB.\n\nC.\n\n`)
		const last = sectioned.replace(`${section}\n\n`, '').replace('End.\n', `End.\n\n${section}\n`)
		const middle = sectioned.replace(`${section}\n\n`, '').replace('B.\n', `B.\n${section}\n`)
		expect(merge3(sectioned, last, middle)).toHaveProperty('text')
		expect(companionNoteMerge(sectioned, last, middle)).toBeNull()
		// A note holding the merge's own mark character.
		expect(companionNoteMerge(base, disk, base.replace('My summary', 'My\u0000summary'))).toBeNull()
	})

	test('a clash in the person’s own text, or two renumberings at once, gives null', () => {
		const disk = note(companion(highlight('h1', 1), highlight('h2', 2), highlight('h3', 3)), around.replace('My summary', 'Disk’s summary'))
		const doc = note(companion(highlight('h1', 1), highlight('h2', 2)), around.replace('My summary', 'Doc’s summary'))
		expect(companionNoteMerge(base, disk, doc)).toBeNull()

		// Two page tools on two devices from the same numbering: which side stands needs the PDF, which this can't read.
		const renumbered = (id: string, at: number) => note(recordRemap(readCompanionNote(base).companion, { id, pages: makeRemap(5, [{ op: 'delete', at }]).pages, sha256: id, count: 4 }))
		expect(companionNoteMerge(base, renumbered('desktop', 5), renumbered('phone', 4))).toBeNull()

		// The same renumbering on both sides (one page tool, its note already synced), then a highlight added on each:
		// the main note's numbering moved on in both, and merges (only a part reads that as two renumberings).
		const shared = readCompanionNote(renumbered('desktop', 5)).companion
		const added = (id: string, page: number) => note({ ...shared, annotations: [...shared.annotations, { ...highlight(id, page), map: shared.header.pageMap }] })
		expect(ids(companionNoteMerge(base, added('h3', 3), added('h4', 4))!).sort()).toEqual(['h1', 'h2', 'h3', 'h4'])
	})
})
