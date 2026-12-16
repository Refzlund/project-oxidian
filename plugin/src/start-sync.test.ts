import { describe, expect, test } from 'bun:test'
import { NoteMerges } from '@oxidian/sync-client'
import { emptyCompanion, readCompanionNote, writeCompanionNote } from './features/pdf/core/companion'
import type { Annotation } from './features/pdf/core/types'
import type OxidianPlugin from './main'
import { startSync } from './start-sync'

/*
	Starting sync is also where other features register in it: the PDF feature's merge of companion notes. Graded
	through the merges a stand-in sync hands out, as sync's engine asks them.
*/

const highlight = (id: string, page: number): Annotation => ({ id, type: 'highlight', page, map: 0, color: 'yellow', quads: [[72, 600, 300, 612]], quote: { exact: id, prefix: '', suffix: '' } })

/** A companion note holding highlights with these ids, on page 1 onwards. */
const note = (...ids: string[]) => writeCompanionNote(null, { ...emptyCompanion(), annotations: ids.map((id, i) => highlight(id, i + 1)) }, 'Paper.pdf')

describe('starting sync', () => {
	test('sets the plugin’s sync, and companion notes then merge annotation by annotation in it', () => {
		const merges = new NoteMerges()
		const cleanUps: (() => void)[] = []
		const plugin = { register: (cleanUp: () => void) => void cleanUps.push(cleanUp) } as unknown as OxidianPlugin
		const sync = { merges } as unknown as OxidianPlugin['sync']
		startSync(plugin, () => sync)

		expect(plugin.sync).toBe(sync)
		const merged = merges.merge('Papers/Paper.pdf.annotations.md', note('h1'), note('h1', 'h2'), note('h1', 'h3'))
		expect('text' in merged && readCompanionNote(merged.text).companion.annotations.map((a) => a.id).sort()).toEqual(['h1', 'h2', 'h3'])
		// (Taken away with the plugin.)
		expect(cleanUps).toHaveLength(1)
	})
})
