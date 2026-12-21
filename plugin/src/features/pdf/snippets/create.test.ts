import { describe, expect, test } from 'bun:test'
import type { App } from 'obsidian'
import type { DrawingElement } from '../../drawings/model'
import { saveSnippet } from './create'
import { snippetOf } from './model'
import { padStroke } from './pad-ink'

/** A vault in memory, enough of one to save snippets in. */
function fakeApp(texts: Record<string, string> = {}) {
	const files = new Map(Object.entries(texts))
	const folders = new Set<string>()
	const file = (path: string) => (files.has(path) ? { path } : null)
	const vault = {
		getAbstractFileByPath: file,
		getFileByPath: file,
		getFolderByPath: (path: string) => (folders.has(path) ? { path } : null),
		createFolder: async (path: string) => void folders.add(path),
		create: async (path: string, text: string) => void files.set(path, text),
		process: async ({ path }: { path: string }, change: (text: string) => string) => {
			files.set(path, change(files.get(path)!))
			return files.get(path)!
		}
	}
	return { app: { vault } as unknown as App, files, folders }
}

const stroke = padStroke({ points: [[10, 10, 0.5], [40, 30, 0.5], [80, 12, 0.5]], times: [0, 16, 32], pressure: false })

describe('saveSnippet', () => {
	test('a signature drawn on the pad is a snippet, as its note reads', async () => {
		const { app, files, folders } = fakeApp()
		const saved = await saveSnippet(app, 'Oxidian/Snippets', { name: 'Signature', elements: [stroke] })
		expect(saved).toMatchObject({ path: 'Oxidian/Snippets/Signature.md', name: 'Signature', kind: 'drawn' })
		expect(folders).toContain('Oxidian/Snippets')
		expect(snippetOf(saved.path, files.get(saved.path)!)).toEqual(saved)
	})

	test('a name taken is numbered; no name is a Snippet', async () => {
		const { app } = fakeApp({ 'S/Signature.md': '' })
		expect((await saveSnippet(app, 'S', { name: 'Signature', text: 'Ann' })).path).toBe('S/Signature 2.md')
		expect((await saveSnippet(app, 'S', { name: '', text: 'Ann' })).path).toBe('S/Snippet.md')
	})

	test('replacing keeps the note and its own words, and takes the new elements', async () => {
		const { app, files } = fakeApp()
		const first = await saveSnippet(app, 'S', { name: 'Signature', text: 'Ann' })
		files.set(first.path, files.get(first.path)!.replace('---\n', '---\nowner: Ann\n'))
		const second = await saveSnippet(app, 'S', { name: '', elements: [stroke as DrawingElement] }, first)
		expect(second).toMatchObject({ path: first.path, kind: 'drawn' })
		expect(files.get(first.path)).toContain('owner: Ann')
		expect(files.size).toBe(1)
	})
})

test('a dot on the pad is ink too', () => {
	const dot = padStroke({ points: [[10, 10, 0.5]], times: [0], pressure: false })
	expect(dot.points.length).toBeGreaterThan(1)
	expect(dot.stroke).toBe('default')
})
