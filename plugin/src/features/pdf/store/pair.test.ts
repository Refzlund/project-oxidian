import { expect, test } from 'bun:test'
import { doc } from '../../../testing/obsidian-dom'
import { followRename, notesOfDeletedPdf, partnerMove } from './pair'

test('a moved PDF takes its note to the note’s name for the new path', () => {
	expect(partnerMove({ path: 'Read/Paper v2.pdf', extension: 'pdf' }, 'Inbox/Paper.pdf')).toEqual({ from: 'Inbox/Paper.pdf.annotations.md', to: 'Read/Paper v2.pdf.annotations.md' })
})

test('a moved note takes its PDF along; renamed away from a companion name, it has left its PDF', () => {
	expect(partnerMove({ path: 'Read/Paper.pdf.annotations.md', extension: 'md' }, 'Inbox/Paper.pdf.annotations.md')).toEqual({ from: 'Inbox/Paper.pdf', to: 'Read/Paper.pdf' })
	expect(partnerMove({ path: 'Inbox/My notes.md', extension: 'md' }, 'Inbox/Paper.pdf.annotations.md')).toBeNull()
	expect(partnerMove({ path: 'Inbox/Other.md', extension: 'md' }, 'Inbox/Some.md')).toBeNull()
})

test('following a move stops by itself: the second event finds its partner already in place', () => {
	// The PDF moved; its note follows; the note's move then points back at the PDF where it already is.
	const first = partnerMove({ path: 'B/Paper.pdf', extension: 'pdf' }, 'A/Paper.pdf')!
	const second = partnerMove({ path: first.to, extension: 'md' }, first.from)!
	expect(second).toEqual({ from: 'A/Paper.pdf', to: 'B/Paper.pdf' })
	// (`from` no longer exists then, so nothing moves.)
})

/** A vault of paths, and a file manager that renames (or fails to). */
function fakeApp(paths: string[], failRename = false) {
	const files = new Map(paths.map((path) => [path, { path, name: path.split('/').pop()! }]))
	const renamed: [string, string][] = []
	const app = {
		vault: {
			getFiles: () => [...files.values()],
			getFileByPath: (path: string) => files.get(path) ?? null,
			getAbstractFileByPath: (path: string) => files.get(path) ?? null
		},
		fileManager: {
			renameFile: async (file: { path: string }, to: string) => {
				if (failRename) throw new Error('EBUSY')
				renamed.push([file.path, to])
				files.delete(file.path)
				files.set(to, { path: to, name: to.split('/').pop()! })
			}
		}
	}
	return { app: app as never, renamed, paths: () => [...files.keys()].sort() }
}

test('a renamed PDF moves its note; a moved note moves its PDF; then it stops', async () => {
	const { app, renamed, paths } = fakeApp(['B/Paper.pdf', 'A/Paper.pdf.annotations.md'])
	const said: string[] = []
	expect(await followRename(app, { path: 'B/Paper.pdf', extension: 'pdf', name: 'Paper.pdf' }, 'A/Paper.pdf', (m) => said.push(m))).toBe('moved')
	expect(paths()).toEqual(['B/Paper.pdf', 'B/Paper.pdf.annotations.md'])
	// The note's own move event: its PDF is already where it should be.
	expect(await followRename(app, { path: 'B/Paper.pdf.annotations.md', extension: 'md', name: 'Paper.pdf.annotations.md' }, 'A/Paper.pdf.annotations.md', (m) => said.push(m))).toBe('none')
	expect(renamed).toEqual([['A/Paper.pdf.annotations.md', 'B/Paper.pdf.annotations.md']])
	expect(said).toEqual([])
})

test.each(['there by then', 'gone by then, with its folder'])('a PDF renamed again while its notes were on their way has them with it in the end (the first new place %s)', async (place) => {
	const paths = ['A/Paper.pdf.annotations.md', 'A/Paper.pdf.annotations 51-100.md']
	const { app, renamed, paths: now } = fakeApp(['B/Paper.pdf', ...paths])
	const said: string[] = []
	const { vault, fileManager } = app as { vault: { getFileByPath(path: string): { path: string } | null }; fileManager: { renameFile(file: { path: string }, to: string): Promise<void> } }
	const move = fileManager.renameFile
	const pdf = { path: 'B/Paper.pdf', extension: 'pdf', name: 'Paper.pdf' }
	const follow = (from: string) => followRename(app, pdf, from, (m) => said.push(m))
	const second: Promise<string>[] = []
	fileManager.renameFile = async (file, to) => {
		if (!second.length) {
			pdf.path = 'C/Paper.pdf'
			await move(vault.getFileByPath('B/Paper.pdf')!, pdf.path)
			second.push(follow('B/Paper.pdf'))
			await Bun.sleep(1)
		}
		if (place.startsWith('gone') && to.startsWith('B/')) throw new Error('ENOENT')
		await move(file, to)
	}
	expect(await follow('A/Paper.pdf')).toBe('moved')
	expect(await second[0]).toBe('none')
	expect(now()).toEqual(['C/Paper.pdf', 'C/Paper.pdf.annotations 51-100.md', 'C/Paper.pdf.annotations.md'])
	expect(renamed.length).toBe(place.startsWith('gone') ? 3 : 5)
	expect(said).toEqual([])
})

/** A vault as Obsidian's: files keep their object, every rename is an event that `followRename` hears, and moving one takes a while. */
function livingVault(paths: string[]) {
	const at = (path: string) => ({ path, name: path.split('/').pop()!, extension: path.split('.').pop()! })
	const files = new Map(paths.map((path) => [path, at(path)]))
	const said: string[] = []
	let moves = 0
	const rename = (from: string, to: string) => {
		const file = files.get(from)
		if (!file || files.has(to)) throw new Error(`${from} can’t go to ${to}`)
		files.delete(from)
		files.set(to, Object.assign(file, at(to)))
		// (One that never ends is ended.)
		if (moves++ < 30) void followRename(app, file, from, (m) => said.push(m))
	}
	const app = {
		vault: { getFiles: () => [...files.values()], getFileByPath: (path: string) => files.get(path) ?? null, getAbstractFileByPath: (path: string) => files.get(path) ?? null },
		fileManager: { renameFile: async (file: { path: string }, to: string) => (await Bun.sleep(10), rename(file.path, to)) }
	} as never
	return { rename, said, moves: () => moves, paths: () => [...files.keys()].sort() }
}

test('a PDF renamed and back at once stays there with its note, and nothing goes to and fro', async () => {
	const { rename, said, moves, paths } = livingVault(['A/Paper.pdf', 'A/Paper.pdf.annotations.md'])
	rename('A/Paper.pdf', 'B/Paper.pdf')
	await Bun.sleep(3)
	rename('B/Paper.pdf', 'A/Paper.pdf')
	await Bun.sleep(150)
	expect(paths()).toEqual(['A/Paper.pdf', 'A/Paper.pdf.annotations.md'])
	expect(moves()).toBe(4)
	expect(said).toEqual([])
})

test('a PDF renamed again between its notes’ moves: all are with it, and nobody is told of a failure', async () => {
	const notes = ['.annotations.md', '.annotations 51-100.md', '.annotations 101-150.md']
	const { rename, said, paths } = livingVault(['A/Paper.pdf', ...notes.map((end) => `A/Paper.pdf${end}`)])
	rename('A/Paper.pdf', 'B/Paper.pdf')
	await Bun.sleep(25)
	rename('B/Paper.pdf', 'C/Paper.pdf')
	await Bun.sleep(200)
	expect(paths()).toEqual(['C/Paper.pdf', ...notes.map((end) => `C/Paper.pdf${end}`)].sort())
	expect(said).toEqual([])
})

test('a partner whose new name is taken stays, and the person is told; a failed move is told too', async () => {
	const taken = fakeApp(['New.pdf', 'Paper.pdf.annotations.md', 'New.pdf.annotations.md'])
	const said: string[] = []
	expect(await followRename(taken.app, { path: 'New.pdf', extension: 'pdf', name: 'New.pdf' }, 'Paper.pdf', (m) => said.push(m))).toBe('taken')
	expect(taken.renamed).toEqual([])
	const failing = fakeApp(['New.pdf', 'Paper.pdf.annotations.md'], true)
	expect(await followRename(failing.app, { path: 'New.pdf', extension: 'pdf', name: 'New.pdf' }, 'Paper.pdf', (m) => said.push(m))).toBe('failed')
	expect(said).toHaveLength(2)
})

test('deleting a PDF with a note asks about it, and its parts; other files and PDFs without one ask nothing', () => {
	const { app } = fakeApp(['Paper.pdf.annotations 51-100.md', 'Paper.pdf.annotations.md', 'Notes.md'])
	expect(notesOfDeletedPdf(app, { path: 'Paper.pdf', extension: 'pdf' }).map((note) => note.path)).toEqual(['Paper.pdf.annotations.md', 'Paper.pdf.annotations 51-100.md'])
	expect(notesOfDeletedPdf(app, { path: 'Other.pdf', extension: 'pdf' })).toEqual([])
	expect(notesOfDeletedPdf(app, { path: 'Notes.md', extension: 'md' })).toEqual([])
})

test('a renamed PDF moves its note’s parts too, and they stop there', async () => {
	const { app, renamed, paths } = fakeApp(['B/Paper.pdf', 'A/Paper.pdf.annotations.md', 'A/Paper.pdf.annotations 51-100.md', 'A/Paper.pdf.annotations 101-150.md', 'A/Other.md'])
	const said: string[] = []
	expect(await followRename(app, { path: 'B/Paper.pdf', extension: 'pdf', name: 'Paper.pdf' }, 'A/Paper.pdf', (m) => said.push(m))).toBe('moved')
	expect(paths()).toEqual(['A/Other.md', 'B/Paper.pdf', 'B/Paper.pdf.annotations 101-150.md', 'B/Paper.pdf.annotations 51-100.md', 'B/Paper.pdf.annotations.md'])
	// A part's own move event: its PDF is already where it should be.
	expect(await followRename(app, { path: 'B/Paper.pdf.annotations 51-100.md', extension: 'md', name: 'Paper.pdf.annotations 51-100.md' }, 'A/Paper.pdf.annotations 51-100.md', (m) => said.push(m))).toBe('none')
	expect(renamed).toHaveLength(3)
	expect(said).toEqual([])
})

test('the file explorer hides a PDF’s notes and their parts, never the conflict copies the store leaves to compare', async () => {
	const css = await Bun.file(new URL('../../../../styles.css', import.meta.url)).text()
	// The titles the hiding rule picks out, as `.nav-file-title[…]` selectors (one per line of its selector list).
	const rule = /((?:body\.oxidian-hide-pdf-companions [^\n]*\n)+)/.exec(css)?.[1] ?? ''
	const titles = rule
		.split(/,\s*\n/)
		.map((line) => line.trim().replace(/\s*\{$/, '').replace(/^body\.oxidian-hide-pdf-companions \.nav-file:has\(> /, '').replace(/\)$/, ''))
		.filter(Boolean)
	expect(titles.length).toBeGreaterThanOrEqual(2)
	const hidden = (path: string) => {
		const title = doc.createElement('div')
		title.className = 'nav-file-title'
		title.setAttribute('data-path', path)
		// (happy-dom misreads a `(` quoted inside `:not()`, which a browser doesn't: the `:not()` is matched on its own.)
		return titles.some((selector) => {
			const [, matched, not] = /^(.*?)(?::not\((.*)\))?$/.exec(selector)!
			return title.matches(matched) && !(not && title.matches(`.nav-file-title${not}`))
		})
	}
	expect(hidden('Papers/Paper.pdf.annotations.md')).toBe(true)
	expect(hidden('Papers/Paper.pdf.annotations 51-100.md')).toBe(true)
	expect(hidden('Papers/Paper.pdf.annotations (conflict 2026-12-12 1405).md')).toBe(false)
	expect(hidden('Papers/Paper.md')).toBe(false)
	// The parts of a PDF whose name or folder says "conflict" stay hidden too.
	expect(hidden('Conflict studies/Conflict of laws.pdf.annotations 51-100.md')).toBe(true)
})
