import { describe, expect, test } from 'bun:test'
import { TFile, type Plugin } from 'obsidian'
import { syncRenames } from '../../sync/vault-fs'
import { linkRewrites, registerCommentRenames } from './note-renames'

/*
	Links in comments follow renames made on this device, and are left alone for renames sync applies (the
	device that renamed has rewritten them already).
*/

const message = (text: string) => `{"id":"m0000001","type":"message","thread":"k3a9x2m1","by":"p1","name":"Ada","at":"2026-12-12T10:00:00.000Z","text":${JSON.stringify(text)}}`
const note = (text: string) => `Body [[Old plan]] stays.\n\n<!-- oxidian-comments\n${message(text)}\n-->\n`

/** A vault in memory, and the plugin's rename listener registered on it. */
function fakeVault(files: Record<string, string>) {
	let onRename: ((file: unknown, oldPath: string) => void) | null = null
	const writes: string[] = []
	const fileOf = (path: string) => Object.assign(new TFile(), { path, extension: 'md' })
	const vault = {
		on: (name: string, callback: (file: unknown, oldPath: string) => void) => {
			if (name === 'rename') onRename = callback
			return {}
		},
		getMarkdownFiles: () => Object.keys(files).map(fileOf),
		cachedRead: async (file: { path: string }) => files[file.path],
		process: async (file: { path: string }, fn: (text: string) => string) => {
			files[file.path] = fn(files[file.path])
			writes.push(file.path)
			return files[file.path]
		}
	}
	const plugin = { app: { vault }, registerEvent: () => {} } as unknown as Plugin
	registerCommentRenames(plugin)
	/** Obsidian reports a rename of `from` to `to`; resolves once the rewrite is done. */
	const rename = async (from: string, to: string) => {
		onRename!(fileOf(to), from)
		await new Promise((resolve) => setTimeout(resolve, 10))
	}
	return { files, writes, rename }
}

describe('links in comments after a rename', () => {
	test('a rename on this device rewrites the comment’s link, not the note’s own text', async () => {
		const vault = fakeVault({ 'Notes/A.md': note('See [[Old plan]]') })
		await vault.rename('Old plan.md', 'New plan.md')
		expect(vault.files['Notes/A.md']).toBe(note('See [[New plan]]').replace('Body [[New plan]]', 'Body [[Old plan]]'))
		expect(vault.writes).toEqual(['Notes/A.md'])
	})

	test('a rename sync applies is skipped', async () => {
		const vault = fakeVault({ 'Notes/A.md': note('See [[Old plan]]') })
		syncRenames.add('New plan.md')
		try {
			await vault.rename('Old plan.md', 'New plan.md')
		} finally {
			syncRenames.delete('New plan.md')
		}
		expect(vault.files['Notes/A.md']).toBe(note('See [[Old plan]]'))
		expect(vault.writes).toEqual([])
	})

	test('notes whose comments don’t name the file are not written', async () => {
		const vault = fakeVault({ 'Notes/A.md': note('Nothing linked'), 'Notes/B.md': 'No comments [[Old plan]]' })
		await vault.rename('Old plan.md', 'New plan.md')
		expect(vault.writes).toEqual([])
	})

	test('only message lines change, one edit per line', () => {
		const text = note('[[Old plan]] and [[Old plan|the plan]]')
		const edits = linkRewrites(text, 'Old plan.md', 'New plan.md')
		expect(edits).toHaveLength(1)
		expect(edits[0].insert).toContain('[[New plan]] and [[New plan|the plan]]')
	})
})
