/*
	What `sync.ts` writes into a note's frontmatter: a stand-in `app` hands `processFrontMatter`'s callback a copy
	of the note's frontmatter and keeps what the callback left, key order included (Obsidian writes the keys in
	the object's order).
*/

import { describe, expect, test } from 'bun:test'
import type { TFile } from 'obsidian'
import { exact } from '../math/value'
import type { Result } from './expression'
import type { SaveOptions } from './frontmatter'
import { VariablesService } from './service'
import { registerFrontmatterSync } from './sync'

/** One note: its text and frontmatter. */
interface Note {
	text: string
	frontmatter?: Record<string, unknown>
}

/**
 * Saves one note's variables through `registerFrontmatterSync`'s "save now" function.
 * @param provided - values a provider adds (how a spreadsheet's named cells, and here rich values, reach saving)
 * @param options - passed to the save, as **Save variables again** passes `upgradeOlderSaves`
 * @returns each frontmatter `processFrontMatter` left, in order; empty when nothing was written
 */
async function save(note: Note, provided: Record<string, Result> = {}, settings = { enabled: true, saveToFrontmatter: true }, options: SaveOptions = {}) {
	const file = { path: 'Note.md', extension: 'md' } as TFile
	const writes: Record<string, unknown>[] = []
	const app = {
		vault: { cachedRead: async () => note.text, getFileByPath: () => file },
		metadataCache: {
			on: () => ({}),
			getFileCache: () => ({ frontmatter: note.frontmatter }),
			getFirstLinkpathDest: () => null
		},
		fileManager: {
			processFrontMatter: async (_file: TFile, change: (frontmatter: Record<string, unknown>) => void) => {
				const frontmatter = structuredClone(note.frontmatter ?? {})
				change(frontmatter)
				writes.push(frontmatter)
			}
		}
	}
	const plugin = { app, settings: { data: { variables: settings } }, registerEvent: () => {}, register: () => {} }
	const service = new VariablesService(app as never)
	service.addValueProvider(() => new Map(Object.entries(provided)))
	const saveNow = registerFrontmatterSync(plugin as never, service)
	await saveNow(file, options)
	return writes
}

describe('saving a note’s variables into its frontmatter', () => {
	test('plain values write `variables` alone, and no `variables exact`', async () => {
		const writes = await save({ text: '**$x = 2**', frontmatter: { title: 'T' } })
		expect(writes).toEqual([{ title: 'T', variables: { $x: 2 } }])
	})

	test('a rich value writes both in one write, `variables exact` placed right after `variables`', async () => {
		const writes = await save({ text: '**$n = 2**', frontmatter: { title: 'T', variables: { $n: 2 }, tags: ['a'] } }, { third: { value: exact(1n, 3n) } })
		expect(writes).toHaveLength(1)
		expect(writes[0]).toEqual({ title: 'T', variables: { $n: 2, $third: 0.333333333333 }, 'variables exact': { $third: '1/3' }, tags: ['a'] })
		expect(Object.keys(writes[0])).toEqual(['title', 'variables', 'variables exact', 'tags'])
	})

	test('a `variables exact` written after the fact (only it changed) still goes right after `variables`', async () => {
		const writes = await save({ text: '', frontmatter: { variables: { $third: 0.333333333333 }, tags: ['a'] } }, { third: { value: exact(1n, 3n) } })
		expect(writes).toHaveLength(1)
		expect(Object.keys(writes[0])).toEqual(['variables', 'variables exact', 'tags'])
	})

	test('an orphaned `variables exact` in a note without assignments is removed', async () => {
		const writes = await save({ text: 'No maths here.', frontmatter: { title: 'T', 'variables exact': { $x: '1/3' } } })
		expect(writes).toEqual([{ title: 'T' }])
	})

	test('an older version\'s `"5 km"` stays on a plain save and becomes the quantity when the save asks to upgrade it', async () => {
		const note = { text: '**$d = 5 km**', frontmatter: { variables: { $d: '5 km' } } }
		expect(await save(note)).toEqual([])
		expect(await save(note, {}, undefined, { upgradeOlderSaves: true })).toEqual([{ variables: { $d: 5 }, 'variables exact': { $d: '5 km' } }])
	})

	test("an older version's wrong number for date arithmetic stays, unless a provider gives the variable", async () => {
		// The older version read the dates as subtractions: 2026 - 12 - 24 - 2026 - 12 - 1.
		const note = { text: '**$d = 2026-12-24 - 2026-12-01**', frontmatter: { variables: { $d: -49 } } }
		expect(await save(note)).toEqual([])
		expect(await save(note, { d: { value: 7 } })).toEqual([{ variables: { $d: 7 } }])
		expect(await save(note, {}, undefined, { upgradeOlderSaves: true })).toEqual([{ variables: { $d: 23 } }])
	})

	test('a note with no assignments and nothing saved is never written', async () => {
		expect(await save({ text: 'No maths here.', frontmatter: { title: 'T' } })).toEqual([])
	})

	test('both properties are written under the note’s own spelling, never as a second property', async () => {
		const writes = await save({ text: '**$x = 2**', frontmatter: { Variables: { $x: 1 }, 'Variables Exact': { $x: '1/3' } } })
		expect(writes).toEqual([{ Variables: { $x: 2 } }])
		const rich = await save({ text: '', frontmatter: { Variables: { $x: 1 }, 'Variables Exact': { $x: '1/3' } } }, { x: { value: exact(1n, 4n) } })
		expect(rich).toEqual([{ Variables: { $x: 0.25 }, 'Variables Exact': { $x: '1/4' } }])
	})

	test('nothing is written while saving to properties is off', async () => {
		expect(await save({ text: '**$x = 2**' }, {}, { enabled: true, saveToFrontmatter: false })).toEqual([])
	})
})
