import { describe, expect, test } from 'bun:test'
import { merge3 } from '@oxidian/content'
import { emptyCompanion, readCompanionNote, writeCompanionNote } from './companion'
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

	test('a part note merges the same way', () => {
		const part = (...annotations: Annotation[]) => writeCompanionNote(null, { ...emptyCompanion(), header: { version: 1, pageMap: 0, remaps: [], part: '51-100' }, annotations: annotations.map((a) => ({ ...a, page: a.page + 50 })) }, 'Paper.pdf')
		const merged = companionNoteMerge(part(highlight('h1', 1)), part(highlight('h1', 1), highlight('h3', 3)), part(highlight('h1', 1), highlight('h4', 4)))!
		expect(ids(merged).sort()).toEqual(['h1', 'h3', 'h4'])
		expect(readCompanionNote(merged).companion.header.part).toBe('51-100')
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
	})
})
