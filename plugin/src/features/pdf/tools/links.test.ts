import { afterEach, describe, expect, mock, test } from 'bun:test'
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

const { followPageChanges, followSummary, keptOnDemandCap, registerLinkHolder } = await import('./links')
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

/**
 * A vault where some notes and canvases are sync's placeholders (`local`: a note's frontmatter alone, a canvas
 * empty), with a stand-in for sync that downloads `server`'s text, and is offline for any path not in it.
 * Right after a download neither Obsidian's metadata cache nor the vault's cache has caught up, so both keep
 * answering what they knew before.
 */
function keptOnDemandVault(local: Record<string, string>, server: Record<string, string>, options: { bookmarks?: unknown[] } = {}) {
	const v = fakeApp({ 'Papers/Paper.pdf': new Uint8Array([1]), ...local }, options)
	const placeholders = new Set(Object.keys(local))
	const placeholderText = new Map(Object.entries(local))
	const linksBefore = v.app.metadataCache.resolvedLinks
	Object.defineProperty(v.app.metadataCache, 'resolvedLinks', { get: () => linksBefore })
	const cachedRead = v.app.vault.cachedRead
	v.app.vault.cachedRead = async (file: FakeFile) => placeholderText.get(file.path) ?? cachedRead(file)
	const asked: string[] = []
	setOnDemandFiles(() => ({
		placeholderOf: (path: string) => (placeholders.has(path) ? { size: 1 } : null),
		async downloadNow(path: string) {
			asked.push(path)
			if (!(path in server)) return false
			await v.app.vault.modify(v.file(path), server[path])
			placeholders.delete(path)
			return true
		},
		markUsed: async () => {},
		connected: true,
		events: { on: () => () => {} }
	}))
	return { v, asked }
}

/** A placeholder note's frontmatter. */
const head = '---\ntags: reading\n---\n'

describe('notes and canvases sync keeps on demand', () => {
	afterEach(() => setOnDemandFiles(() => null))

	test('under the cap, each is downloaded and followed; one that can’t be is left whole and listed as unchecked', async () => {
		const { v, asked } = keptOnDemandVault(
			{ 'Notes/Kept.md': head, 'Notes/Away.md': head, 'Boards/Kept.canvas': '' },
			{
				'Notes/Kept.md': `${head}The result: [[Paper.pdf#page=3]].\n`,
				'Boards/Kept.canvas': JSON.stringify({ nodes: [{ id: 'a', type: 'file', file: 'Papers/Paper.pdf', subpath: '#page=3' }], edges: [] })
			}
		)
		const result = await followPageChanges(v.app as never, { pdf: v.file('Papers/Paper.pdf') as never, remap }, false)
		expect(asked.sort()).toEqual(['Boards/Kept.canvas', 'Notes/Away.md', 'Notes/Kept.md'])
		expect(v.textOf('Notes/Kept.md')).toBe(`${head}The result: [[Paper.pdf#page=1]].\n`)
		expect(JSON.parse(v.textOf('Boards/Kept.canvas')!).nodes[0].subpath).toBe('#page=1')
		expect(result.changed).toBe(2)
		expect(result.unchecked).toEqual(['Notes/Away.md'])
		expect(result.failed).toEqual([])
		expect(v.textOf('Notes/Away.md')).toBe(head)
	})

	test('past the cap, the rest are left whole, untouched even in their frontmatter, until Download and check them follows them once', async () => {
		const name = (i: number) => `Held/N${String(i).padStart(2, '0')}.md`
		const count = keptOnDemandCap + 3
		const local: Record<string, string> = {}
		const server: Record<string, string> = {}
		for (let i = 1; i <= count; i++) {
			local[name(i)] = head
			server[name(i)] = `${head}See [[Paper.pdf#page=3]].\n`
		}
		// Past the cap, one whose frontmatter (here on the device) links the PDF too.
		const linkedHead = '---\nsource: "[[Paper.pdf#page=3]]"\n---\n'
		local[name(count)] = linkedHead
		server[name(count)] = `${linkedHead}See [[Paper.pdf#page=3]].\n`
		const { v, asked } = keptOnDemandVault(local, server, { bookmarks: [{ type: 'file', path: 'Papers/Paper.pdf', subpath: '#page=3', title: 'Result' }] })

		const first = await followPageChanges(v.app as never, { pdf: v.file('Papers/Paper.pdf') as never, remap }, false)
		const left = [name(count - 2), name(count - 1), name(count)]
		expect(asked).toHaveLength(keptOnDemandCap)
		expect(asked).not.toContain(left[0])
		expect(first.unchecked).toEqual(left)
		expect(first.changed).toBe(keptOnDemandCap + 1)
		for (const path of left) expect(v.textOf(path)).toBe(local[path])

		const later = await first.checkUnchecked(false)
		expect(asked.slice(keptOnDemandCap)).toEqual(left)
		expect(later.unchecked).toEqual([])
		expect(later.changed).toBe(4)
		expect(v.textOf(name(count))).toBe('---\nsource: "[[Paper.pdf#page=1]]"\n---\nSee [[Paper.pdf#page=1]].\n')
		// Exactly once: what the first pass followed isn't moved again (page 1 would become 2), Bookmarks included.
		for (let i = 1; i <= count; i++) expect(v.textOf(name(i))).toContain('See [[Paper.pdf#page=1]].')
		expect((v.bookmarks!.items[0] as { subpath: string }).subpath).toBe('#page=1')
		expect(v.bookmarks!.saves).toBe(1)
	})

	test('Download and check them is refused once the PDF has changed since: its pages are numbered differently now', async () => {
		const local: Record<string, string> = {}
		const server: Record<string, string> = {}
		for (let i = 0; i <= keptOnDemandCap; i++) {
			local[`Held/N${String(i).padStart(2, '0')}.md`] = head
			server[`Held/N${String(i).padStart(2, '0')}.md`] = `${head}See [[Paper.pdf#page=3]].\n`
		}
		const { v, asked } = keptOnDemandVault(local, server)
		const first = await followPageChanges(v.app as never, { pdf: v.file('Papers/Paper.pdf') as never, remap }, false)
		const last = `Held/N${keptOnDemandCap}.md`
		expect(first.unchecked).toEqual([last])
		v.file('Papers/Paper.pdf').stat.mtime += 1
		const later = await first.checkUnchecked(false)
		expect(asked).toHaveLength(keptOnDemandCap)
		expect(later.unchecked).toEqual([last])
		expect(v.textOf(last)).toBe(head)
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

	test('counts the notes kept on demand that weren’t checked, even when nothing else needs saying', () => {
		expect(followSummary('Paper.pdf', { changed: 0, files: 0, problems: [], failed: [], unchecked: ['A.md'] })).toEqual({
			headline: 'No links to Paper.pdf needed updating.',
			uncheckedLine: '1 note kept on demand on this device wasn’t checked:'
		})
		expect(followSummary('Paper.pdf', { changed: 0, files: 0, problems: [], failed: [], unchecked: ['A.md', 'B.canvas'] })?.uncheckedLine).toBe('2 files kept on demand on this device weren’t checked:')
	})

	test('says nothing when nothing changed', () => {
		expect(followSummary('Paper.pdf', { changed: 0, files: 0, problems: [], failed: [] })).toBeNull()
	})
})
