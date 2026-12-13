import { describe, expect, mock, test } from 'bun:test'
import { FakeFile, fakeApp } from './fake-app'

const notices: string[] = []
mock.module('obsidian', () => ({
	TFile: FakeFile,
	Notice: class {
		constructor(message: string) {
			notices.push(String(message))
		}
		hide() {}
	},
	normalizePath: (path: string) => path,
	Modal: class {},
	FuzzySuggestModal: class {},
	Platform: { isMobile: false },
	requestUrl: async () => ({ arrayBuffer: new ArrayBuffer(0) })
}))

const { followPageChanges, followSummary, registerLinkHolder } = await import('./links')
const { setOnDemandFiles } = await import('../store/on-demand')

/** A vault with the PDF and links to it in every place Oxidian keeps them. */
function vault() {
	return fakeApp(
		{
			'Papers/Paper.pdf': new Uint8Array([1]),
			'Notes/Reading.md': 'See [[Paper.pdf#page=3|result]], not [[Paper.pdf#page=2]].\n```js\n// [[Paper.pdf#page=3]] in code stays\n```\n',
			'Notes/Sketch.md': '---\noxidian-drawing: true\n---\n```oxidian-drawing\n{"version":1}\n{"id":"p","type":"pdf","x":0,"y":0,"w":1,"h":1,"link":"[[Paper.pdf#page=3&rect=1,2,3,4]]"}\n```\n',
			'Notes/Unrelated.md': 'Nothing to see.',
			'Boards/Board.canvas': JSON.stringify({ nodes: [{ id: 'a', type: 'file', file: 'Papers/Paper.pdf', subpath: '#page=1' }], edges: [] })
		},
		{ bookmarks: [{ type: 'file', path: 'Papers/Paper.pdf', subpath: '#page=3', title: 'Result' }] }
	)
}

/** Page 2 deleted, page 3 moved to the front. */
const remap = [2, null, 1]

describe('following page changes across the vault', () => {
	test('every place rewrites its own links; links to deleted pages are listed, not moved', async () => {
		const v = vault()
		const result = await followPageChanges(v.app as never, { pdf: v.file('Papers/Paper.pdf') as never, remap }, false)
		expect(v.textOf('Notes/Reading.md')).toContain('See [[Paper.pdf#page=1|result]], not [[Paper.pdf#page=2]].')
		expect(v.textOf('Notes/Reading.md')).toContain('// [[Paper.pdf#page=3]] in code stays')
		expect(v.textOf('Notes/Sketch.md')).toContain('"link":"[[Paper.pdf#page=1&rect=1,2,3,4]]"')
		expect(JSON.parse(v.textOf('Boards/Board.canvas')!).nodes[0].subpath).toBe('#page=2')
		expect((v.bookmarks!.items[0] as { subpath: string }).subpath).toBe('#page=1')
		expect(v.bookmarks!.saves).toBe(1)
		expect(result.changed).toBe(4)
		expect(result.problems).toEqual([{ where: 'Notes/Reading.md', text: '[[Paper.pdf#page=2]]', status: 'deleted' }])
		expect(result.failed).toEqual([])
		// A file with nothing to change isn't written.
		expect(v.record.writes.some((w) => w.includes('Unrelated'))).toBe(false)
	})

	test('Undo link changes puts every place back', async () => {
		const v = vault()
		const before = Object.fromEntries(v.paths().map((path) => [path, v.textOf(path)]))
		const result = await followPageChanges(v.app as never, { pdf: v.file('Papers/Paper.pdf') as never, remap }, false)
		await result.undo()
		for (const path of v.paths()) expect(v.textOf(path)).toBe(before[path])
		expect((v.bookmarks!.items[0] as { subpath: string }).subpath).toBe('#page=3')
	})

	test('a link to another PDF of the same name is left alone', async () => {
		const v = fakeApp({
			'Papers/Paper.pdf': new Uint8Array([1]),
			'Other/Paper.pdf': new Uint8Array([2]),
			'Other/Note.md': 'Theirs: [[Paper.pdf#page=3]]',
			'Notes/Reading.md': 'Ours: [[Papers/Paper.pdf#page=3]]'
		})
		const result = await followPageChanges(v.app as never, { pdf: v.file('Papers/Paper.pdf') as never, remap }, false)
		expect(v.textOf('Other/Note.md')).toBe('Theirs: [[Paper.pdf#page=3]]')
		expect(v.textOf('Notes/Reading.md')).toBe('Ours: [[Papers/Paper.pdf#page=1]]')
		expect(result.changed).toBe(1)
	})

	test('pages that moved into new files take links with them, named as each note would link them', async () => {
		const v = fakeApp({ 'Papers/Paper.pdf': new Uint8Array([1]), 'Papers/Paper (part 2).pdf': new Uint8Array([1]), 'Notes/Reading.md': '[[Paper.pdf#page=2]] [[Paper.pdf#page=1]]' })
		await followPageChanges(v.app as never, { pdf: v.file('Papers/Paper.pdf') as never, remap: [1, 1], newFiles: [null, 'Papers/Paper (part 2).pdf'] }, false)
		expect(v.textOf('Notes/Reading.md')).toBe('[[Paper (part 2).pdf#page=1]] [[Paper.pdf#page=1]]')
	})

	test('a registered holder runs with the rest, and one that fails doesn’t stop the others', async () => {
		const v = vault()
		const seen: (number | null)[][] = []
		const off = registerLinkHolder({
			id: 'test-holder',
			label: 'test things',
			async follow(context) {
				seen.push([...context.pages])
				return { changed: 2, files: 1, problems: [], undo: async () => {} }
			}
		})
		const offBroken = registerLinkHolder({
			id: 'broken',
			label: 'broken things',
			async follow() {
				throw new Error('boom')
			}
		})
		const logged = console.error
		console.error = () => {}
		try {
			const result = await followPageChanges(v.app as never, { pdf: v.file('Papers/Paper.pdf') as never, remap }, false)
			expect(seen).toEqual([remap])
			expect(result.changed).toBe(6)
			expect(result.failed).toEqual(['broken things'])
		} finally {
			console.error = logged
			off()
			offBroken()
		}
	})

	test('notes and canvases sync keeps on demand are downloaded and followed; one that can’t be is listed as not checked', async () => {
		// On this device each is sync's placeholder: a note's frontmatter alone, a canvas empty. The server
		// holds their whole text.
		const v = fakeApp({
			'Papers/Paper.pdf': new Uint8Array([1]),
			'Notes/Kept.md': '---\ntags: reading\n---\n',
			'Notes/Away.md': '---\ntags: reading\n---\n',
			'Boards/Kept.canvas': ''
		})
		const server: Record<string, string> = {
			'Notes/Kept.md': '---\ntags: reading\n---\nThe result: [[Paper.pdf#page=3]].\n',
			'Boards/Kept.canvas': JSON.stringify({ nodes: [{ id: 'a', type: 'file', file: 'Papers/Paper.pdf', subpath: '#page=3' }], edges: [] })
		}
		const placeholders = new Set(['Notes/Kept.md', 'Notes/Away.md', 'Boards/Kept.canvas'])
		// What Obsidian knew before the downloads: right after one, neither the metadata cache nor the vault's
		// cache has caught up with the new text yet.
		const placeholderText = new Map(v.paths().map((path) => [path, v.textOf(path)!]))
		const linksBefore = v.app.metadataCache.resolvedLinks
		Object.defineProperty(v.app.metadataCache, 'resolvedLinks', { get: () => linksBefore })
		const cachedRead = v.app.vault.cachedRead
		v.app.vault.cachedRead = async (file: FakeFile) => placeholderText.get(file.path) ?? cachedRead(file)
		const asked: string[] = []
		setOnDemandFiles(() => ({
			placeholderOf: (path: string) => (placeholders.has(path) ? { size: 1 } : null),
			async downloadNow(path: string) {
				asked.push(path)
				// Offline for this one.
				if (!(path in server)) return false
				await v.app.vault.modify(v.file(path), server[path])
				placeholders.delete(path)
				return true
			},
			markUsed: async () => {},
			connected: true,
			events: { on: () => () => {} }
		}))
		const logged = console.error
		console.error = () => {}
		try {
			const result = await followPageChanges(v.app as never, { pdf: v.file('Papers/Paper.pdf') as never, remap }, false)
			expect(asked.sort()).toEqual(['Boards/Kept.canvas', 'Notes/Away.md', 'Notes/Kept.md'])
			expect(v.textOf('Notes/Kept.md')).toBe('---\ntags: reading\n---\nThe result: [[Paper.pdf#page=1]].\n')
			expect(JSON.parse(v.textOf('Boards/Kept.canvas')!).nodes[0].subpath).toBe('#page=1')
			expect(result.changed).toBe(2)
			expect(result.failed).toEqual(['Notes/Away.md'])
			// The note that couldn't be downloaded is left exactly as it was.
			expect(v.textOf('Notes/Away.md')).toBe('---\ntags: reading\n---\n')
		} finally {
			console.error = logged
			setOnDemandFiles(() => null)
		}
	})

	test('a holder registered with a built-in’s id replaces it', async () => {
		const v = vault()
		const off = registerLinkHolder({ id: 'canvas', label: 'canvases', follow: async () => ({ changed: 0, files: 0, problems: [], undo: async () => {} }) })
		try {
			await followPageChanges(v.app as never, { pdf: v.file('Papers/Paper.pdf') as never, remap }, false)
			expect(JSON.parse(v.textOf('Boards/Board.canvas')!).nodes[0].subpath).toBe('#page=1')
		} finally {
			off()
		}
	})
})

describe('the notice', () => {
	test('counts the changes and names what needs attention', () => {
		const problem = { where: 'A.md', text: '[[Paper.pdf#page=2]]', status: 'deleted' as const }
		expect(followSummary('Paper.pdf', { changed: 3, files: 2, problems: [problem], failed: [] })).toEqual({
			headline: 'Updated 3 links to Paper.pdf in 2 places.',
			problemsLine: '1 link pointed at deleted pages and was left as it was:'
		})
		expect(followSummary('Paper.pdf', { changed: 1, files: 1, problems: [{ ...problem, status: 'split' }], failed: ['drawings'] })).toEqual({
			headline: 'Updated 1 link to Paper.pdf in 1 place.',
			problemsLine: '1 link could only partly follow:',
			failedLine: 'Links in drawings couldn’t be checked; see the developer console.'
		})
	})

	test('says nothing when nothing changed', () => {
		expect(followSummary('Paper.pdf', { changed: 0, files: 0, problems: [], failed: [] })).toBeNull()
	})
})
