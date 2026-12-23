import { describe, expect, test } from 'bun:test'
import type { Claim } from '@oxidian/protocol'
import { folderMarks, marksCss, safeColor } from './marks'

const agent = (name: string, folders: string[], more: Partial<{ color: string; ended: number }> = {}) => ({ name, color: more.color ?? '#112233', ended: more.ended ?? null, working: folders.map((folder) => ({ folder, at: 1 })) })
const claim = (folder: string, name: string) => ({ folder, name, color: '#445566' }) as Claim

describe('which folders are marked', () => {
	test('each folder once, with everyone in it; the top of the vault has no row to mark', () => {
		expect(folderMarks([agent('Claude', ['Site', '']), agent('Codex', ['site'], { color: '#aabbcc' })], [claim('Log', 'Claude')])).toEqual([
			{ folder: 'Log', text: 'AI: Claude', color: '#445566' },
			{ folder: 'Site', text: 'AI: Claude, Codex', color: '#112233' }
		])
	})

	test('a name that says AI already is not said twice; one that only starts with those letters is', () => {
		const text = (name: string) => folderMarks([agent(name, ['Site'])], [])[0].text
		expect(['AI', 'AI 2', 'AIsha'].map(text)).toEqual(['AI', 'AI 2', 'AI: AIsha'])
	})

	test('an ended agent works nowhere', () => {
		expect(folderMarks([agent('Claude', ['Site'], { ended: 5 })], [])).toEqual([])
	})
})

describe('the stylesheet', () => {
	/** A name and a folder that would end the string and add a rule of their own, were they not escaped. */
	const hostile = 'x"; } body { display: none } /*\n\\'

	test('names, paths and colours from others stay inside their strings', () => {
		const css = marksCss([{ folder: `A/${hostile}`, text: hostile, color: 'red; } body { display: none }' }])
		expect(css).not.toContain('body {')
		expect(css).not.toContain('display: none')
		// Every rule is one line, and its only braces are its own.
		for (const line of css.split('\n')) expect(line.match(/[{}]/g)).toEqual(['{', '}'])
		expect(css).toContain('var(--text-accent)')
	})

	test('only #rrggbb is a colour', () => {
		expect(safeColor('#E8590c')).toBe('#E8590c')
		for (const bad of ['red', '#fff', '#e8590c; x', 'url(x)', '']) expect(safeColor(bad)).toBe('var(--text-accent)')
	})

	test('a mark is on the folder, and on the closed folders above that hide it', () => {
		const css = marksCss([{ folder: 'Site/Agents/Claude', text: 'Claude', color: '#e8590c' }])
		expect(css).toContain('.nav-folder-title[data-path="Site/Agents/Claude"]::after')
		expect(css).toContain('.nn-navitem[data-drag-type="folder"][data-path="Site/Agents/Claude"] .nn-navitem-name::after')
		expect(css).toContain('.nav-folder.is-collapsed > .nav-folder-title[data-path="Site"]::after')
		// (mutant: marking the folders above whether or not they're closed)
		expect(css).not.toContain(', .nav-folder-title[data-path="Site"]')
		expect(css.split('\n').some((l) => l.startsWith('.nav-folder-title[data-path="Site"]'))).toBe(false)
	})

	test("a folder's own mark wins over one from below", () => {
		const css = marksCss([
			{ folder: 'Site', text: 'Codex', color: '#112233' },
			{ folder: 'Site/Docs', text: 'Claude', color: '#e8590c' }
		])
		expect(css).not.toContain('is-collapsed > .nav-folder-title[data-path="Site"]')
	})

	test('nothing marked, nothing drawn', () => expect(marksCss([])).toBe(''))
})
