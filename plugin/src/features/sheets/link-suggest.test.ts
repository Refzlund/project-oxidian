import { describe, expect, test } from 'bun:test'
import { completeLink, linkQueryAt, rankLinkTargets, vaultLinkTargets, type LinkTarget } from './link-suggest'

const target = (path: string): LinkTarget => {
	const basename = path.replace(/^.*\//, '').replace(/\.md$/, '')
	return { path, basename, linktext: basename }
}

describe('typing a link in a cell', () => {
	test('the link being typed after an unclosed `[[` on the caret’s line', () => {
		expect(linkQueryAt('See [[Bud', 9)).toEqual({ start: 6, query: 'Bud' })
		expect(linkQueryAt('[[', 2)).toEqual({ start: 2, query: '' })
		expect(linkQueryAt('See [[Budget]] and [[Re', 23)).toEqual({ start: 21, query: 'Re' })
	})

	test('nothing outside one: closed, on an earlier line, or once a heading, block or shown text starts', () => {
		expect(linkQueryAt('See [[Budget]] now', 18)).toBeNull()
		expect(linkQueryAt('[[Bud\nget', 9)).toBeNull()
		expect(linkQueryAt('[[Budget#Ja', 11)).toBeNull()
		expect(linkQueryAt('[[Budget|my', 11)).toBeNull()
		expect(linkQueryAt('[[Budget^b', 10)).toBeNull()
		expect(linkQueryAt('plain text', 5)).toBeNull()
	})

	test('a finished link the caret was clicked into opens nothing, so Enter still finishes the cell', () => {
		// (Picking there turned `See [[Bud|get]]` into `See [[Budget]]get]]`.)
		expect(linkQueryAt('See [[Budget]]', 9)).toBeNull()
		expect(linkQueryAt('See [[Budget]]', 12)).toBeNull()
		expect(completeLink('See [[Budget]]', 9, 'Budget')).toEqual({ text: 'See [[Budget]]', caret: 9 })
		// A later link on the line doesn't close this one.
		expect(linkQueryAt('[[Bu and [[Other]]', 4)).toEqual({ start: 2, query: 'Bu' })
	})

	test('no list in a formula, where [[ means nothing', () => {
		expect(linkQueryAt('=Table1[[Col', 12)).toBeNull()
	})

	test('names starting with what’s typed first, then names and paths containing it, shorter first', () => {
		const all = ['Projects/Budget 2026.md', 'Budget.md', 'Old budget.md', 'Budgeting/Notes.md', 'Other.md'].map(target)
		expect(rankLinkTargets('bud', all).map((t) => t.basename)).toEqual(['Budget', 'Budget 2026', 'Old budget', 'Notes'])
		expect(rankLinkTargets('zzz', all)).toEqual([])
		expect(rankLinkTargets('', all, 2)).toHaveLength(2)
	})

	test('the picked link replaces what was typed and is closed, once', () => {
		expect(completeLink('See [[Bud', 9, 'Budget 2026')).toEqual({ text: 'See [[Budget 2026]]', caret: 19 })
		// Typed in the middle of a sentence: what follows stays.
		expect(completeLink('A [[Bu and more', 6, 'Budget')).toEqual({ text: 'A [[Budget]] and more', caret: 12 })
		expect(completeLink('no link', 3, 'Budget')).toEqual({ text: 'no link', caret: 3 })
	})
})

test('the vault’s files, each in Obsidian’s own link text from this note', () => {
	const app = {
		vault: { getFiles: () => [{ path: 'Projects/Budget.md', basename: 'Budget', extension: 'md' }, { path: 'img/logo.png', basename: 'logo', extension: 'png' }] },
		metadataCache: { fileToLinktext: (file: { path: string }, from: string, omit?: boolean) => `${file.path}|${from}|${omit}` }
	}
	// Link text is asked for only when read (the few suggestions shown), not for every file.
	let asked = 0
	const counting = { ...app, metadataCache: { fileToLinktext: (...args: [{ path: string }, string, boolean?]) => (asked++, app.metadataCache.fileToLinktext(...args)) } }
	const targets = vaultLinkTargets(counting as never, 'Sheet.md')
	expect(asked).toBe(0)
	expect(targets[0].linktext).toBe('Projects/Budget.md|Sheet.md|true')
	expect(asked).toBe(1)
	expect(vaultLinkTargets(app as never, 'Sheet.md')).toEqual([
		{ linktext: 'Projects/Budget.md|Sheet.md|true', path: 'Projects/Budget.md', basename: 'Budget' },
		{ linktext: 'img/logo.png|Sheet.md|true', path: 'img/logo.png', basename: 'logo' }
	])
})
