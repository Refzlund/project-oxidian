import { describe, expect, test } from 'bun:test'
import { agentFolderLevel } from '@oxidian/access'
import { LIMITS, VaultPathSchema, type AgentFolder } from '@oxidian/protocol'
import { allFolders, choose, choiceAt, chosenFolders, folderRows, foldersProblem, tidy, treeKey, typedFolder, typedHidden, withoutClosed, type FolderChoice } from './folders'

const VAULT = ['Site plan', 'Site', 'Site/Docs', 'Site/Agents', 'Diary', '.trash', '/']
const rows = (chosen: AgentFolder[], open: string[] = [], query = '') =>
	folderRows(allFolders(VAULT, chosen), VAULT, chosen, new Set(open), query).map((r) => `${'  '.repeat(r.depth)}${r.name}: ${r.choice}${r.from === null ? '' : r.from === r.path ? ' (chosen)' : ` (from ${r.from || 'the vault'})`}${r.missing ? ' (missing)' : ''}`)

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

describe('keys in the list', () => {
	const open = new Set<string>()
	const press = (key: string, at: string, fixed = false) => treeKey(key, folderRows(allFolders(VAULT, []), VAULT, [], open, fixed ? 'docs' : ''), at, (p) => open.has(p), fixed)

	test('up, down, first and last, stopping at the ends', () => {
		open.clear()
		expect(press('ArrowDown', '')).toEqual({ go: 'Diary' })
		expect(press('ArrowUp', 'Diary')).toEqual({ go: '' })
		expect(press('ArrowUp', '')).toBeNull()
		expect(press('End', '')).toEqual({ go: 'Site plan' })
		expect(press('ArrowDown', 'Site plan')).toBeNull()
		expect(press('Home', 'Site')).toEqual({ go: '' })
	})

	test('right opens, then goes in; left closes, then goes up', () => {
		open.clear()
		expect(press('ArrowRight', 'Site')).toEqual({ toggle: 'Site' })
		open.add('Site')
		expect(press('ArrowRight', 'Site')).toEqual({ go: 'Site/Agents' })
		expect(press('ArrowRight', 'Site/Agents')).toBeNull()
		expect(press('ArrowLeft', 'Site/Docs')).toEqual({ go: 'Site' })
		expect(press('ArrowLeft', 'Site')).toEqual({ toggle: 'Site' })
		open.clear()
		expect(press('ArrowLeft', 'Site')).toEqual({ go: '' })
	})

	test("searching shows everything, so nothing opens or closes; other keys aren't the list's", () => {
		expect(press('ArrowRight', 'Site', true)).toEqual({ go: 'Site/Docs' })
		expect(press('ArrowLeft', 'Site', true)).toEqual({ go: '' })
		expect(press('Enter', 'Site')).toEqual({ choose: 'Site' })
		expect(press('Tab', 'Site')).toBeNull()
		expect(press('ArrowDown', 'Gone')).toBeNull()
	})
})

describe('choosing', () => {
	test('a choice below stays when the folder above changes, and goes once it says the same', () => {
		let chosen = choose([], 'Site', 'read')
		chosen = choose(chosen, 'Site/Agents', 'edit')
		expect(chosen).toEqual([
			{ path: 'Site', level: 'read' },
			{ path: 'Site/Agents', level: 'edit' }
		])
		expect(choose(chosen, 'Site', 'edit')).toEqual([{ path: 'Site', level: 'edit' }])
		// (mutant: dropping every choice below) Hidden above keeps the edit below it.
		expect(choose(chosen, 'Site', 'hidden')).toEqual([{ path: 'Site/Agents', level: 'edit' }])
	})

	test('"Not visible" is kept only where something above would show it', () => {
		expect(choose([], 'Diary', 'hidden')).toEqual([])
		expect(choose([{ path: '', level: 'read' }], 'Diary', 'hidden')).toEqual([
			{ path: '', level: 'read' },
			{ path: 'Diary', level: 'hidden' }
		])
	})

	test('letter case makes no second folder', () => {
		expect(choose([{ path: 'Site', level: 'read' }], 'site', 'edit')).toEqual([{ path: 'site', level: 'edit' }])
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

describe('"Propose changes": a folder read, and its Lanes folder edited', () => {
	const PAIR: AgentFolder[] = [
		{ path: 'Site', level: 'read' },
		{ path: 'Site/Lanes', level: 'edit' }
	]

	test('is sent as those two, and read back from them as the one choice, in any letter case, without a row for a Lanes folder that is not there', () => {
		expect(choose([], 'Site', 'propose')).toEqual(PAIR)
		expect(rows(PAIR, ['Site'])).toEqual(['The whole vault: hidden', '  Diary: hidden', '  Site: propose (chosen)', '    Agents: propose (from Site)', '    Docs: propose (from Site)', '  Site plan: hidden'])
		expect(chosenFolders(PAIR)).toEqual([{ path: 'Site', choice: 'propose' }])
		// Made by hand before there was a word for it, the other way round and in other letters.
		expect(chosenFolders([{ path: 'site/lanes', level: 'edit' }, { path: 'Site', level: 'read' }])).toEqual([{ path: 'site', choice: 'propose' }])
		expect(choose([], '', 'propose')).toEqual([
			{ path: '', level: 'read' },
			{ path: 'Lanes', level: 'edit' }
		])
	})

	test('a Lanes folder that is in the vault has its row, and says what it is', () => {
		const vault = [...VAULT, 'Site/Lanes']
		const lanes = folderRows(allFolders(vault, PAIR), vault, PAIR, new Set(['Site'])).find((r) => r.path === 'Site/Lanes')!
		expect(lanes).toMatchObject({ choice: 'edit', missing: false })
		// Taking the edit away there leaves a folder that is only read, and it says so.
		expect(chosenFolders(choose(PAIR, 'Site/Lanes', 'read'))).toEqual([{ path: 'Site', choice: 'read' }])
	})

	test('another choice takes both parts away (mutant: leaving the Lanes folder to be edited)', () => {
		for (const choice of ['hidden', 'read', 'edit'] as const) {
			const after = choose(PAIR, 'Site', choice)
			expect(choiceAt('Site', after)).toBe(choice)
			expect(choiceAt('Site/Lanes', after)).toBe(choice)
		}
	})

	test('only half of it is shown as what it is', () => {
		// Lanes that may be written beside a folder nobody may read; and a folder edited but for its lanes.
		expect(chosenFolders([{ path: 'Site/Lanes', level: 'edit' }])).toEqual([{ path: 'Site/Lanes', choice: 'edit' }])
		expect(rows([{ path: 'Site/Lanes', level: 'edit' }], ['Site'])).toContain('    Lanes: edit (chosen) (missing)')
		const odd: AgentFolder[] = [{ path: 'Site', level: 'edit' }, { path: 'Site/Lanes', level: 'read' }]
		expect(chosenFolders(odd)).toEqual(odd.map((f) => ({ path: f.path, choice: f.level })))
		expect(choiceAt('Site', odd)).toBe('edit')
	})

	test('something else chosen inside its lanes stays, and stays on screen', () => {
		const chosen = choose(PAIR, 'Site/Lanes/old', 'hidden')
		expect(rows(chosen, ['Site', 'Site/Lanes'])).toContain('      old: hidden (chosen) (missing)')
		expect(choiceAt('Site', chosen)).toBe('propose')
	})

	test('the folder below can be edited, kept out, or go back to what is above; "Read only" would change nothing there, and says so', () => {
		const row = (chosen: AgentFolder[], path: string) => folderRows(allFolders(VAULT, chosen), VAULT, chosen, new Set(['Site'])).find((r) => r.path === path)!
		expect(row(PAIR, 'Site/Docs').proposedAbove).toBe(true)
		expect(row(PAIR, 'Site').proposedAbove).toBe(false)
		expect(choose(PAIR, 'Site/Docs', 'read')).toEqual(PAIR)
		const edited = choose(PAIR, 'Site/Docs', 'edit')
		expect(choiceAt('Site/Docs', edited)).toBe('edit')
		// (mutant: a second pair, whose lanes would lie apart from the others)
		expect(choose(edited, 'Site/Docs', 'propose')).toEqual(PAIR)
	})

	test('inside a folder that may be edited, it takes the editing away but for the lanes', () => {
		const chosen = choose([{ path: '', level: 'edit' }], 'Site', 'propose')
		expect(chosen).toEqual([{ path: '', level: 'edit' }, ...PAIR])
		expect(agentFolderLevel('Site/a.md', chosen)).toBe('read')
		expect(choiceAt('Diary', chosen)).toBe('edit')
	})

	test('whatever was chosen before, a choice is what its folder then says, and other folders beside it keep theirs', () => {
		const choices: FolderChoice[] = ['hidden', 'read', 'propose', 'edit']
		const paths = ['', 'A', 'A/b']
		for (let n = 0; n < choices.length ** paths.length; n++) {
			const before = paths.reduce<AgentFolder[]>((chosen, path, i) => choose(chosen, path, choices[Math.floor(n / choices.length ** i) % choices.length]), [])
			for (const path of ['A', 'A/b', 'C'])
				for (const choice of choices) {
					const above = choiceAt(path.includes('/') ? 'A' : '', before)
					const after = choose(before, path, choice)
					expect(choiceAt(path, after)).toBe(choice === 'read' && above === 'propose' ? 'propose' : choice)
					expect(choiceAt('B', after)).toBe(choiceAt('B', before))
				}
		}
	})
})

test('what is chosen must let it see something, and fit the server', () => {
	expect(foldersProblem([])).toContain('at least one folder')
	expect(foldersProblem([{ path: 'A', level: 'hidden' }])).toContain('at least one folder')
	expect(foldersProblem([{ path: 'A', level: 'read' }])).toBeNull()
	expect(foldersProblem(Array.from({ length: LIMITS.agentFoldersMax + 1 }, (_, i) => ({ path: `F${i}`, level: 'read' as const })))).toContain('50 folders')
	// As the server counts, the Lanes folder with it: its refusal would read as that of a server too old.
	const refused = (path: string) => !!(VaultPathSchema['~standard'].validate(path) as { issues?: unknown }).issues
	const longest = `${'a/'.repeat(511)}ab`
	expect(longest).toHaveLength(1024)
	expect(foldersProblem(choose([], longest, 'edit'))).toBeNull()
	expect(foldersProblem(choose([], longest, 'propose'))).toContain('too long')
	expect(refused(longest)).toBe(false)
	expect(refused(`${longest}c`)).toBe(true)
})

test('a folder typed by hand: tidied, or refused with the reason', () => {
	expect(typedFolder(' /Projects\\Site/ Agents / ')).toEqual({ path: 'Projects/Site/Agents' })
	expect(typedFolder(' / ')).toEqual({ problem: 'Type the name of a folder.' })
	expect(typedFolder('Site/.scratch')).toEqual({ problem: expect.stringContaining('Add it under “Hidden folders” first') })
	expect(typedFolder('Site/.scratch/New', ['.scratch'])).toEqual({ path: 'Site/.scratch/New' })
	for (const path of ['Site/.obsidian', 'Site/.scratch/.git']) expect([path, typedFolder(path, ['.scratch'])]).toEqual([path, { problem: expect.stringContaining('never given') }])
	expect(typedFolder('.scratch/New', ['.scratch'])).toEqual({ problem: expect.stringContaining('very top') })
	for (const bad of ['a:b', 'con', 'Site/..']) expect('problem' in typedFolder(bad)).toBe(true)
})

describe('hidden folders', () => {
	test('typed by name or by place, tidied, once each; what can not be given says why', () => {
		expect(typedHidden(' .scratch/ ', [])).toEqual({ entry: '.scratch' })
		expect(typedHidden('Site\\.scratch', ['.scratch'])).toEqual({ entry: 'Site/.scratch' })
		for (const [text, why] of [
			['', 'Type the name'],
			['scratch', 'starts with a dot'],
			['.obsidian', 'never given'],
			['Site/.GIT', 'never given'],
			['.scratch/a/.b', 'very top'],
			['.a:b', "can't hold"],
			['.SCRATCH', 'there already']
		]) expect([text, typedHidden(text, ['.scratch'])]).toEqual([text, { problem: expect.stringContaining(why) }])
		const many = Array.from({ length: LIMITS.agentHiddenMax }, (_, i) => `.x${i}`)
		expect(typedHidden('.more', many)).toEqual({ problem: expect.stringContaining(String(LIMITS.agentHiddenMax)) })
	})

	test('one given by its place has a row of its own, not said to be missing; one by name has none', () => {
		const chosen: AgentFolder[] = [{ path: 'Site', level: 'read' }]
		expect(allFolders(VAULT, chosen, ['.other', 'Site/.scratch'])).toEqual(['', 'Diary', 'Site', 'Site/.scratch', 'Site/Agents', 'Site/Docs', 'Site plan'])
		const [row] = folderRows(allFolders(VAULT, chosen, ['Site/.scratch']), VAULT, chosen, new Set(['Site'])).filter((r) => r.name === '.scratch')
		expect(row).toMatchObject({ choice: 'read', from: 'Site', missing: false })
	})

	test('taken back, what was chosen for it goes too, and nothing else (mutant: leaving it to be sent)', () => {
		const chosen: AgentFolder[] = [{ path: 'Site', level: 'read' }, { path: 'Site/.a', level: 'edit' }, { path: 'Site/.b/c', level: 'edit' }, { path: 'Old/.gone', level: 'edit' }]
		expect(withoutClosed(chosen, ['Site/.a', '.b'], ['.b']).map((f) => f.path)).toEqual(['Site', 'Site/.b/c', 'Old/.gone'])
	})
})
