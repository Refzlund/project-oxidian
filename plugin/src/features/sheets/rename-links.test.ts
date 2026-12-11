import { expect, test } from 'bun:test'
import { followSheetRename, renameSheetInReferences } from './rename-links'

test('references to cells of a renamed sheet follow; others stay', () => {
	const text = "Total {{Budget:'Old name'!A1}}, {{Budget:old name!B2:C3|x}}, {{Other:'Old name'!A1}}, {{Budget:Data!A1}}, {{Budget:A1}}"
	const result = renameSheetInReferences(text, (note) => note === 'Budget', 'Old name', 'Totals')
	expect(result.text).toBe("Total {{Budget:Totals!A1}}, {{Budget:Totals!B2:C3|x}}, {{Other:'Old name'!A1}}, {{Budget:Data!A1}}, {{Budget:A1}}")
	expect(result.changed).toBe(2)
})

test('a new name that needs quotes gets them', () => {
	expect(renameSheetInReferences('{{Budget:Data!A1}}', () => true, 'data', 'Q1 numbers').text).toBe("{{Budget:'Q1 numbers'!A1}}")
})

test('the notice’s undo turns the cell references back to the old sheet name', async () => {
	const budget = { path: 'Budget.md', basename: 'Budget', extension: 'md' }
	const note = { path: 'Note.md', basename: 'Note', extension: 'md' }
	const texts = new Map([['Note.md', "Total {{Budget:'Old'!A1}} and {{Budget:Data!B2}}"]])
	const app = {
		vault: {
			getMarkdownFiles: () => [note],
			cachedRead: async (file: { path: string }) => texts.get(file.path) ?? '',
			process: async (file: { path: string }, fn: (text: string) => string) => {
				const next = fn(texts.get(file.path) ?? '')
				texts.set(file.path, next)
				return next
			}
		},
		metadataCache: {
			getFirstLinkpathDest: (name: string) => (name === 'Budget' ? budget : null),
			getFileCache: () => ({}),
			resolvedLinks: {}
		}
	}
	const undos: (() => void)[] = []
	const said: string[] = []
	await followSheetRename(app as never, budget as never, 'Old', 'New', (text, undo) => {
		said.push(text)
		if (undo) undos.push(undo)
	})
	expect(texts.get('Note.md')).toBe('Total {{Budget:New!A1}} and {{Budget:Data!B2}}')
	expect(undos).toHaveLength(1)
	undos[0]()
	await Bun.sleep(5)
	expect(texts.get('Note.md')).toBe('Total {{Budget:Old!A1}} and {{Budget:Data!B2}}')
	expect(said.at(-1)).toBe('Oxidian: 1 cell reference changed back to “Old”.')
})
