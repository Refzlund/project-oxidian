import { describe, expect, test } from 'bun:test'
import { NoteMerges } from '@oxidian/sync-client'
import { emptyCompanion, readCompanionNote, writeCompanionNote } from '../core/companion'
import type { Annotation } from '../core/types'
import { registerPdfSyncMerge } from './sync-merge'

/*
	The PDF feature's merge, as sync asks it: through the plugin's merges, for companion notes and their parts only,
	and gone once the plugin unloads.
*/

const highlight = (id: string, page: number): Annotation => ({ id, type: 'highlight', page, map: 0, color: 'yellow', quads: [[72, 600, 300, 612]], quote: { exact: id, prefix: '', suffix: '' } })

/** A companion note holding highlights with these ids, on page 1 onwards. */
const note = (...ids: string[]) => writeCompanionNote(null, { ...emptyCompanion(), annotations: ids.map((id, i) => highlight(id, i + 1)) }, 'Paper.pdf')

const base = note('h1')
const disk = note('h1', 'h2')
const doc = note('h1', 'h3')

describe('the companion merge registered with sync', () => {
	test('companion notes and their parts merge annotation by annotation; other notes line by line', () => {
		const merges = new NoteMerges()
		const cleanUps: (() => void)[] = []
		registerPdfSyncMerge({ register: (cleanUp) => cleanUps.push(cleanUp), sync: { merges } })

		for (const path of ['Papers/Paper.pdf.annotations.md', 'Papers/Paper.pdf.annotations 51-100.md']) {
			const merged = merges.merge(path, base, disk, doc)
			expect('text' in merged && readCompanionNote(merged.text).companion.annotations.map((a) => a.id).sort()).toEqual(['h1', 'h2', 'h3'])
		}
		// (The same texts in a note that isn't a companion: the two added lines clash.)
		expect(merges.merge('Papers/Paper.md', base, disk, doc)).toEqual({ conflict: true })

		// Unloaded: taken away, so a companion note merges line by line again.
		expect(cleanUps).toHaveLength(1)
		cleanUps[0]()
		expect(merges.merge('Papers/Paper.pdf.annotations.md', base, disk, doc)).toEqual({ conflict: true })
	})
})
