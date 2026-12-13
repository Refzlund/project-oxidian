import { describe, expect, test } from 'bun:test'
import { applyEdits } from '@oxidian/comments/section'
import { TFile, type Plugin } from 'obsidian'
import { syncRenames } from '../../sync/vault-fs'
import type { NoteCommentsPlugin } from './note-comments'
import { linkRewrites, mayNameRenamed, registerCommentRenames, renameBatcher, type RenameVault } from './note-renames'

/*
	Links in comments follow renames made on this device, and are left alone for renames sync applies (the
	device that renamed has rewritten them already). Renames are batched: a folder's renames cost one pass, and
	that pass reads only the files that may hold comments.
*/

const message = (text: string) => `{"id":"m0000001","type":"message","thread":"k3a9x2m1","by":"p1","name":"Ada","at":"2026-12-12T10:00:00.000Z","text":${JSON.stringify(text)}}`
const note = (text: string) => `Body [[Old plan]] stays.\n\n<!-- oxidian-comments\n${message(text)}\n-->\n`

/** A vault in memory that counts its reads and writes. */
function memoryVault(files: Record<string, string>) {
	const reads: string[] = []
	const writes: string[] = []
	const vault: RenameVault = {
		files: () => Object.keys(files),
		read: async (path) => {
			reads.push(path)
			if (!(path in files)) throw new Error(`${path} is gone`)
			return files[path]
		},
		write: async (path, edits) => {
			files[path] = applyEdits(files[path], edits(files[path]))
			writes.push(path)
		}
	}
	return { files, reads, writes, vault }
}

/** The plugin's rename listener registered on a vault in memory; `candidates` is the comment index's answer. */
function obsidianVault(files: Record<string, string>, candidates: () => string[] | null = () => null, placeholders = new Set<string>()) {
	let onRename: ((file: unknown, oldPath: string) => void) | null = null
	let onModify: ((file: { path: string }) => void) | null = null
	const memory = memoryVault(files)
	const fileOf = (path: string) => Object.assign(new TFile(), { path, extension: 'md' })
	const vault = {
		on: (name: string, callback: (file: unknown, oldPath: string) => void) => {
			if (name === 'rename') onRename = callback
			if (name === 'modify') onModify = (file) => callback(file, '')
			return {}
		},
		getMarkdownFiles: () => Object.keys(files).map(fileOf),
		getFileByPath: (path: string) => (path in files ? fileOf(path) : null),
		cachedRead: (file: { path: string }) => memory.vault.read(file.path),
		process: async (file: { path: string }, fn: (text: string) => string) => {
			files[file.path] = fn(files[file.path])
			memory.writes.push(file.path)
		}
	}
	// Sync keeps `placeholders` on demand: downloaded, they become ordinary files.
	const engine = { placeholderOf: (path: string) => (placeholders.has(path) ? { size: 1 } : null), placeholderMayChange: () => false, downloadNow: async (path: string) => !placeholders.has(path) }
	const plugin = {
		app: { vault, workspace: { getLeavesOfType: () => [] } },
		sync: { bindings: {}, engine },
		registerEvent: () => {},
		register: () => {}
	} as unknown as Plugin & NoteCommentsPlugin
	registerCommentRenames(plugin, candidates)
	/** Obsidian reports renames; resolves once the batch's pass is done. */
	const rename = async (...pairs: [string, string][]) => {
		for (const [from, to] of pairs) onRename!(fileOf(to), from)
		await new Promise((resolve) => setTimeout(resolve, 400))
	}
	/** Sync downloads a placeholder: its real text arrives, and Obsidian reports the change. */
	const download = async (path: string, text: string) => {
		placeholders.delete(path)
		files[path] = text
		onModify!({ path })
		await new Promise((resolve) => setTimeout(resolve, 10))
	}
	return { ...memory, rename, download }
}

describe('links in comments after a rename', () => {
	test('a rename on this device rewrites the comment’s link, not the note’s own text', async () => {
		const vault = obsidianVault({ 'Notes/A.md': note('See [[Old plan]]') })
		await vault.rename(['Old plan.md', 'New plan.md'])
		expect(vault.files['Notes/A.md']).toBe(note('See [[New plan]]').replace('Body [[New plan]]', 'Body [[Old plan]]'))
		expect(vault.writes).toEqual(['Notes/A.md'])
	})

	test('a rename sync applies is skipped', async () => {
		const vault = obsidianVault({ 'Notes/A.md': note('See [[Old plan]]') })
		syncRenames.add('New plan.md')
		try {
			await vault.rename(['Old plan.md', 'New plan.md'])
		} finally {
			syncRenames.delete('New plan.md')
		}
		expect(vault.files['Notes/A.md']).toBe(note('See [[Old plan]]'))
		expect(vault.writes).toEqual([])
	})

	test('notes whose comments don’t name the file are not written', async () => {
		const vault = obsidianVault({ 'Notes/A.md': note('Nothing linked'), 'Notes/B.md': 'No comments [[Old plan]]' })
		await vault.rename(['Old plan.md', 'New plan.md'])
		expect(vault.writes).toEqual([])
	})

	test('only message lines change, one edit per line', () => {
		const text = note('[[Old plan]] and [[Old plan|the plan]]')
		const edits = linkRewrites(text, 'Old plan.md', 'New plan.md')
		expect(edits).toHaveLength(1)
		expect(edits[0].insert).toContain('[[New plan]] and [[New plan|the plan]]')
	})
})

describe('a note sync keeps on demand (only its placeholder here)', () => {
	test('is never written; its renames are applied once it is downloaded', async () => {
		const placeholderText = '---\ntags: [plan]\n---\n'
		// (Sync's record lags: the text read still names the old file, as a note moved in a moment ago would.)
		const vault = obsidianVault({ 'Notes/A.md': note('See [[Old plan]]'), 'Notes/B.md': note('See [[Old plan]]') }, () => null, new Set(['Notes/B.md']))
		await vault.rename(['Old plan.md', 'New plan.md'])
		expect(vault.writes).toEqual(['Notes/A.md'])
		expect(vault.files['Notes/B.md']).toBe(note('See [[Old plan]]'))

		await vault.download('Notes/B.md', placeholderText + note('See [[Old plan]]'))
		expect(vault.writes).toEqual(['Notes/A.md', 'Notes/B.md'])
		expect(vault.files['Notes/B.md']).toContain('See [[New plan]]')
		// Applied once: another change to it writes nothing more.
		await vault.download('Notes/B.md', vault.files['Notes/B.md'])
		expect(vault.writes).toEqual(['Notes/A.md', 'Notes/B.md'])
	})
})

describe('the cost of a rename', () => {
	test('once the comment index has read the vault, a rename reads only the files it lists', async () => {
		const files: Record<string, string> = { 'Notes/A.md': note('See [[Old plan]]') }
		for (let i = 0; i < 50; i++) files[`Other/${i}.md`] = `Plain note ${i}`
		const vault = obsidianVault(files, () => ['Notes/A.md'])
		await vault.rename(['Old plan.md', 'New plan.md'])
		expect(vault.reads).toEqual(['Notes/A.md'])
		expect(vault.writes).toEqual(['Notes/A.md'])
	})

	test('a folder’s renames in one tick are ONE pass: each file read once, every link rewritten', async () => {
		const files: Record<string, string> = {
			'Notes/A.md': note('See [[Plans/One]] and [[Two]]'),
			'Notes/B.md': note('Nothing linked'),
			'Plans/One.md': 'one',
			'Plans/Two.md': 'two'
		}
		for (let i = 0; i < 20; i++) files[`Other/${i}.md`] = `Plain note ${i}`
		const vault = obsidianVault(files)
		const renames: [string, string][] = [
			['Plans/One.md', 'Archive/One.md'],
			['Plans/Two.md', 'Archive/Two.md']
		]
		for (let i = 0; i < 20; i++) renames.push([`Plans/x${i}.md`, `Archive/x${i}.md`])
		await vault.rename(...renames)

		// Before the index has read the vault every note is read, but once per batch, not once per rename.
		expect(vault.reads.length).toBe(Object.keys(files).length)
		expect(new Set(vault.reads).size).toBe(vault.reads.length)
		expect(vault.writes).toEqual(['Notes/A.md'])
		expect(vault.files['Notes/A.md']).toContain('See [[Archive/One]] and [[Two]]')
	})

	test('a file renamed twice in one batch ends up named by its last name', async () => {
		const { vault, files } = memoryVault({ 'A.md': note('See [[Old]]') })
		const batch = renameBatcher(vault, () => null, 1000)
		batch.renamed('Old.md', 'Mid.md')
		batch.renamed('Mid.md', 'New.md')
		await batch.flush()
		expect(files['A.md']).toContain('See [[New]]')
	})

	test('a file that can’t be read is skipped; the others are still written', async () => {
		const { vault, files, writes } = memoryVault({ 'A.md': note('See [[Old]]') })
		const warn = console.warn
		console.warn = () => {}
		try {
			const batch = renameBatcher(vault, () => ['Gone.md', 'A.md'], 1000)
			batch.renamed('Old.md', 'New.md')
			await batch.flush()
		} finally {
			console.warn = warn
		}
		expect(writes).toEqual(['A.md'])
		expect(files['A.md']).toContain('[[New]]')
	})

	test('the cheap check needs a comments section and the renamed file’s name, in any spelling a link uses', () => {
		const renames = [{ from: 'Plans/Old plan.md', to: 'New plan.md' }]
		expect(mayNameRenamed(note('[[old PLAN]]'), renames)).toBe(true)
		expect(mayNameRenamed(note('[x](Plans/Old%20plan.md)'), renames)).toBe(true)
		expect(mayNameRenamed(note('nothing').replace('[[Old plan]]', 'text'), renames)).toBe(false)
		expect(mayNameRenamed('[[Old plan]] with no comments', renames)).toBe(false)
	})
})
