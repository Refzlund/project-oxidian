import { describe, expect, test } from 'bun:test'
import { agentFolderLevel } from '@oxidian/access'
import { LIMITS, type AgentFolder } from '@oxidian/protocol'
import { allFolders, chooseLevel, folderRows, foldersProblem, tidy, typedFolder } from './folders'

const VAULT = ['Site plan', 'Site', 'Site/Docs', 'Site/Agents', 'Diary', '.trash', '/']
const rows = (chosen: AgentFolder[], open: string[] = [], query = '') =>
	folderRows(allFolders(VAULT, chosen), VAULT, chosen, new Set(open), query).map((r) => `${'  '.repeat(r.depth)}${r.name}: ${r.level}${r.from === null ? '' : r.from === r.path ? ' (chosen)' : ` (from ${r.from || 'the vault'})`}${r.missing ? ' (missing)' : ''}`)

describe('the folder list', () => {
	test('as a tree, closed at first, without folders no agent sees', () => {
		expect(allFolders(VAULT, [])).toEqual(['', 'Diary', 'Site', 'Site/Agents', 'Site/Docs', 'Site plan'])
		expect(rows([])).toEqual(['The whole vault: hidden', '  Diary: hidden', '  Site: hidden', '  Site plan: hidden'])
	})

	test("a folder has what the one above it has, until it's chosen itself", () => {
		const chosen: AgentFolder[] = [
			{ path: 'Site', level: 'read' },
			{ path: 'Site/Agents', level: 'edit' }
		]
		expect(rows(chosen, ['Site'])).toEqual(['The whole vault: hidden', '  Diary: hidden', '  Site: read (chosen)', '    Agents: edit (chosen)', '    Docs: read (from Site)', '  Site plan: hidden'])
	})

	test("a chosen folder that isn't in the vault is still listed, with what's above it", () => {
		expect(rows([{ path: 'Site/Lab/Claude', level: 'edit' }], ['Site', 'Site/Lab'])).toEqual([
			'The whole vault: hidden',
			'  Diary: hidden',
			'  Site: hidden',
			'    Agents: hidden',
			'    Docs: hidden',
			'    Lab: hidden (missing)',
			'      Claude: edit (chosen) (missing)',
			'  Site plan: hidden'
		])
	})

	test('searching shows matches in closed folders, and what is above them', () => {
		expect(rows([], [], 'docs')).toEqual(['The whole vault: hidden', '  Site: hidden', '    Docs: hidden'])
	})
})

describe('choosing', () => {
	test('a choice below stays when the folder above changes, and goes once it says the same', () => {
		let chosen = chooseLevel([], 'Site', 'read')
		chosen = chooseLevel(chosen, 'Site/Agents', 'edit')
		expect(chosen).toEqual([
			{ path: 'Site', level: 'read' },
			{ path: 'Site/Agents', level: 'edit' }
		])
		expect(chooseLevel(chosen, 'Site', 'edit')).toEqual([{ path: 'Site', level: 'edit' }])
		// (mutant: dropping every choice below) Hidden above keeps the edit below it.
		expect(chooseLevel(chosen, 'Site', 'hidden')).toEqual([{ path: 'Site/Agents', level: 'edit' }])
	})

	test('"Not visible" is kept only where something above would show it', () => {
		expect(chooseLevel([], 'Diary', 'hidden')).toEqual([])
		expect(chooseLevel([{ path: '', level: 'read' }], 'Diary', 'hidden')).toEqual([
			{ path: '', level: 'read' },
			{ path: 'Diary', level: 'hidden' }
		])
	})

	test('letter case makes no second folder', () => {
		expect(chooseLevel([{ path: 'Site', level: 'read' }], 'site', 'edit')).toEqual([{ path: 'site', level: 'edit' }])
	})

	test('tidying never changes what the agent may do anywhere', () => {
		const levels = ['hidden', 'read', 'edit'] as const
		const paths = ['', 'A', 'A/b', 'A/b/c', 'B']
		// Every combination of a choice, or none, on each path.
		for (let n = 0; n < 4 ** paths.length; n++) {
			const chosen = paths.flatMap((path, i) => {
				const pick = Math.floor(n / 4 ** i) % 4
				return pick === 3 ? [] : [{ path, level: levels[pick] }]
			})
			const short = tidy(chosen)
			for (const path of ['A/x.md', 'A/b/x.md', 'A/b/c/x.md', 'B/x.md', 'x.md']) expect(agentFolderLevel(path, short)).toBe(agentFolderLevel(path, chosen))
			expect(short.length).toBeLessThanOrEqual(chosen.length)
		}
	})
})

test('what is chosen must let it see something, and fit the server', () => {
	expect(foldersProblem([])).toContain('at least one folder')
	expect(foldersProblem([{ path: 'A', level: 'hidden' }])).toContain('at least one folder')
	expect(foldersProblem([{ path: 'A', level: 'read' }])).toBeNull()
	expect(foldersProblem(Array.from({ length: LIMITS.agentFoldersMax + 1 }, (_, i) => ({ path: `F${i}`, level: 'read' as const })))).toContain('50 folders')
})

test('a folder typed by hand: tidied, or refused with the reason', () => {
	expect(typedFolder(' /Projects\\Site/ Agents / ')).toEqual({ path: 'Projects/Site/Agents' })
	expect(typedFolder(' / ')).toEqual({ problem: 'Type the name of a folder.' })
	expect(typedFolder('Site/.obsidian')).toEqual({ problem: 'Agents never see folders whose name starts with a dot.' })
	for (const bad of ['a:b', 'con', 'Site/..']) expect('problem' in typedFolder(bad)).toBe(true)
})
