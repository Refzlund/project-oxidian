import { describe, expect, test } from 'bun:test'
import type { SharingAccess, SharingEntry, SharingTree } from '@oxidian/protocol'
import { buildTree, findNode, isClosed, markAgain, NO_FILTER, staysAsItWas, toggleOf, toggleOps, visibleRows, type FileNode, type FolderNode } from './tree'
import { accessLines, addedNotice, asItWasText, folderLabel, lockText, privateConfirm, reasonText, shareConfirm, statusLabel } from './wording'

const ME = 'arthur'
const names = new Map([
	['arthur', 'Arthur'],
	['basia', 'Basia'],
	['carl', 'Carl']
])

const hiddenFromAll: SharingAccess[] = [
	{ person: 'basia', level: 'hidden', pending: null, loosenAt: null, held: false },
	{ person: 'carl', level: 'hidden', pending: null, loosenAt: null, held: false }
]
const editByAll: SharingAccess[] = hiddenFromAll.map((a) => ({ ...a, level: 'edit' }))

function own(path: string, mine: Partial<NonNullable<SharingEntry['mine']>> = {}): SharingEntry {
	return {
		fileId: path.replace(/\W/g, ''),
		path,
		owner: ME,
		level: 'edit',
		mine: { access: editByAll, property: false, settings: [], rules: [], waiting: false, ...mine }
	}
}
const theirs = (path: string, owner = 'basia', level: SharingEntry['level'] = 'edit'): SharingEntry => ({ fileId: path.replace(/\W/g, ''), path, owner, level })

const journal = { kind: 'folder' as const, target: 'Journal', level: 'hidden' as const }
const tree: SharingTree = {
	now: 1000,
	settings: [journal, { kind: 'folder', target: 'Old/Gone', level: 'hidden' }, { kind: 'file', target: 'NotesPlanmd', level: 'hidden' }],
	entries: [
		own('Journal/Monday.md', { access: hiddenFromAll, settings: [journal] }),
		own('Journal/Deep/Tuesday.md', { access: hiddenFromAll, settings: [journal] }),
		theirs('Journal/Hers.md'),
		own('Notes/Plan.md', { access: hiddenFromAll, settings: [{ kind: 'file', target: 'NotesPlanmd', level: 'hidden' }] }),
		own('Notes/Secret.md', { access: hiddenFromAll, property: true }),
		own('Notes/Open.md'),
		own('Family/Rules.md', { access: editByAll.map((a, i) => (i ? { ...a, level: 'read' } : a)), rules: ['fam'] }),
		own('Fresh.md', { access: hiddenFromAll.map((a) => ({ ...a, pending: 'edit', loosenAt: 21_000 })) }),
		own('Waiting.md', { access: hiddenFromAll, waiting: true }),
		own('Unclear.png', { access: hiddenFromAll, waiting: true, unclear: true }),
		own('Held.md', { access: hiddenFromAll.map((a) => ({ ...a, held: true })) }),
		theirs('Carls/Read.md', 'carl', 'read')
	]
}

const root = buildTree(tree, ME)
const node = <T extends FileNode | FolderNode>(path: string) => findNode(root, path) as T

describe('statuses', () => {
	test('each of my files gets the status its access says', () => {
		expect(node<FileNode>('Journal/Monday.md').status).toBe('private')
		expect(node<FileNode>('Notes/Open.md').status).toBe('shared')
		expect(node<FileNode>('Family/Rules.md').status).toBe('limited')
		expect(node<FileNode>('Fresh.md').status).toBe('becoming')
		expect(node<FileNode>('Fresh.md').opensAt).toBe(21_000)
		expect(node<FileNode>('Waiting.md').status).toBe('new')
		// (No device is waited for any more: it's for me to share.)
		expect(node<FileNode>('Unclear.png').status).toBe('held')
		expect(node<FileNode>('Held.md').status).toBe('held')
	})

	test("other people's files say whose they are and what I may do", () => {
		expect(statusLabel(node<FileNode>('Journal/Hers.md'), names)).toBe("Basia's · Shared")
		expect(statusLabel(node<FileNode>('Carls/Read.md'), names)).toBe("Carl's · Read only")
	})

	test('a file nobody else is in the vault for is shared', () => {
		const alone = buildTree({ now: 0, settings: [], entries: [own('A.md', { access: [] }), own('Made.md', { access: [], agentMade: true }), own('Pic.png', { access: [], unshown: true })] }, ME)
		expect((findNode(alone, 'A.md') as FileNode).status).toBe('shared')
		// But for one an AI made, or that no note shows, that waits for its owner: it's held from whoever is invited later.
		expect(['Made.md', 'Pic.png'].map((path) => (findNode(alone, path) as FileNode).status)).toEqual(['held', 'held'])
	})

	test('with nobody else in the vault yet, what is made Private says Private, and its folder and the filter too', () => {
		const folder = { kind: 'folder' as const, target: 'Journal', level: 'hidden' as const }
		const file = { kind: 'file' as const, target: 'Bmd', level: 'hidden' as const }
		const entries = [own('Journal/A.md', { access: [], settings: [folder] }), own('B.md', { access: [], settings: [file] }), own('C.md', { access: [], property: true }), own('Notes/D.md', { access: [] })]
		const alone = buildTree({ now: 0, settings: [folder, file], entries }, ME)
		const labels = Object.fromEntries(entries.map(({ path }) => [path, statusLabel(findNode(alone, path) as FileNode, names)]))
		expect(labels).toEqual({ 'Journal/A.md': 'Private', 'B.md': 'Private', 'C.md': 'Private', 'Notes/D.md': 'Shared' })
		expect(['Journal', 'Notes'].map((path) => folderLabel(findNode(alone, path) as FolderNode, names))).toEqual([
			{ label: 'Private', counts: '1 private' },
			{ label: 'Shared', counts: '1 shared' }
		])
		expect(visibleRows(alone, new Set(), { ...NO_FILTER, sharing: ['private'] }).map((r) => r.node.path)).toEqual(['Journal', 'Journal/A.md', 'B.md', 'C.md'])
	})

	test('a file an AI made and its person marked Private is Private, in its folder and in the filter too, unless somebody gets it', () => {
		const mark = { kind: 'file' as const, target: 'x', level: 'hidden' as const }
		const made = (access: SharingAccess[], more = {}) => buildTree({ now: 0, settings: [], entries: [own('Work/A.md', { access, agentMade: true, ...more })] }, ME)
		for (const more of [{ settings: [mark] }, { property: true }])
			for (const access of [[], hiddenFromAll]) {
				const work = findNode(made(access, more), 'Work') as FolderNode
				expect([(work.children[0] as FileNode).status, work.summary]).toEqual(['private', 'private'])
			}
		expect((findNode(made(hiddenFromAll), 'Work/A.md') as FileNode).status).toBe('held')
		expect((findNode(made(editByAll, { settings: [mark] }), 'Work/A.md') as FileNode).status).toBe('held')
	})

	test('a note whose properties can\'t be read and say Private is Private, says why, and has no switch', () => {
		const unread = { property: true, unreadable: 'says-private' } as const
		// (Also while nobody else is in the vault.)
		for (const access of [hiddenFromAll, []]) {
			const folder = findNode(buildTree({ now: 0, settings: [], entries: [own('Work/A.md', { access, ...unread })] }, ME), 'Work') as FolderNode
			const note = folder.children[0] as FileNode
			expect([note.status, folder.summary, statusLabel(note, names), isClosed(note)]).toEqual(['private', 'private', 'Private', true])
			expect(note.reasons.map((r) => reasonText(r, new Map()))).toEqual(["a line in its properties says Private, and the properties can't be read"])
			const toggle = toggleOf(note)
			expect(toggle).toEqual({ state: 'on', locked: true, unreadable: 'says-private' })
			expect(toggle.state === 'on' && toggle.locked && lockText(toggle)).toBe("Private: its properties can't be read. Put them right to change this.")
			expect([toggleOps(note), markAgain(note)]).toEqual([null, null])
			// Sharing its folder doesn't count it among what gets open.
			expect(shareConfirm(folder, names, ME)).toContain('0 files in Work')
		}
		// Below a folder with a mark it goes by that one, as every file there.
		const below = buildTree({ now: 0, settings: [journal], entries: [own('Journal/A.md', { access: hiddenFromAll, settings: [journal], ...unread })] }, ME)
		expect(toggleOf(findNode(below, 'Journal/A.md')!)).toEqual({ state: 'on', locked: true, folder: 'Journal' })
	})

	test('a note that says Private somewhere else than at its top says that', () => {
		const note = findNode(buildTree({ now: 0, settings: [], entries: [own('A.md', { access: hiddenFromAll, property: true, unreadable: 'off-top' })] }, ME), 'A.md')!
		const toggle = toggleOf(note)
		expect(toggle.state === 'on' && toggle.locked && lockText(toggle)).toBe("Private: its properties aren't at the top of the note. Put them right to change this.")
		expect(note.kind === 'file' && note.reasons.map((r) => reasonText(r, new Map()))).toEqual(['it says Private, but not in properties at its top'])
	})

	test('a note that stays as it was, as its properties can\'t be read, says so, and can be made Private', () => {
		const stays = { property: false, unreadable: 'as-it-was' } as const
		const withOne = (access: SharingAccess[]) => {
			const folder = findNode(buildTree({ now: 0, settings: [], entries: [own('Work/A.md', { access, ...stays })] }, ME), 'Work') as FolderNode
			return { folder, note: folder.children[0] as FileNode }
		}
		for (const access of [hiddenFromAll, []]) {
			const { folder, note } = withOne(access)
			expect([note.status, folder.summary, isClosed(note), staysAsItWas(note)]).toEqual(['private', 'private', true, 'as-it-was'])
			expect(asItWasText(note, 'as-it-was')).toBe("Its properties can't be read, so others don't get it yet.")
			expect(asItWasText(note, 'long-link')).toBe("A link in it is too long to read, so others don't get it yet.")
			expect(note.reasons.map((r) => reasonText(r, new Map()))).toEqual(["its properties can't be read, so others don't get it yet"])
			expect(toggleOps(note)).toEqual({ makePrivate: true, ops: [{ op: 'mark', kind: 'file', target: note.fileId, level: 'hidden' }] })
			expect(shareConfirm(folder, names, ME)).toContain('0 files in Work')
		}
		const { note } = withOne([hiddenFromAll[0], ...editByAll.slice(1)])
		expect([note.status, asItWasText(note, 'as-it-was')]).toEqual(['limited', "Its properties can't be read, so not everybody gets it yet."])
	})

	test('the countdown is moved to my clock', () => {
		const skewed = buildTree(tree, ME, 500)
		expect((findNode(skewed, 'Fresh.md') as FileNode).opensAt).toBe(21_500)
		expect(accessLines(node<FileNode>('Fresh.md'), names, 11_000)[0]).toBe("Basia can't see it (opens to editing in 10 s)")
	})
})

describe('folders', () => {
	test('a folder sums up what it holds at any depth', () => {
		const j = node<FolderNode>('Journal')
		expect(j.counts.private).toBe(2)
		expect(j.counts.shared).toBe(0)
		expect(j.counts.others.get('basia')).toBe(1)
		expect(j.summary).toBe('mixed')
		expect(folderLabel(j, names)).toEqual({ label: 'Mixed', counts: "2 private, 1 Basia's" })
		expect(node<FolderNode>('Journal/Deep').summary).toBe('private')
		expect(node<FolderNode>('Carls').summary).toBe('theirs')
	})

	test('a marked folder with none of my files in it is still listed', () => {
		const gone = node<FolderNode>('Old/Gone')
		expect(gone.kind).toBe('folder')
		expect(gone.marked).toBe(true)
		expect(folderLabel(gone, names).label).toBe('Private')
	})

	test('folders differing only in letter case are one folder', () => {
		const t = buildTree({ now: 0, settings: [], entries: [own('Journal/a.md'), theirs('journal/b.md')] }, ME)
		expect(t.children.map((c) => c.path)).toEqual(['Journal'])
		expect((t.children[0] as FolderNode).children.map((c) => c.path)).toEqual(['Journal/a.md', 'journal/b.md'])
	})

	test('folders come first, then names in natural order', () => {
		const names = root.children.map((c) => c.name)
		expect(names).toEqual(['Carls', 'Family', 'Journal', 'Notes', 'Old', 'Fresh.md', 'Held.md', 'Unclear.png', 'Waiting.md'])
	})
})

describe('toggles (strictest wins)', () => {
	test('under a Private folder, files and folders are locked on', () => {
		expect(toggleOf(node('Journal/Monday.md'))).toEqual({ state: 'on', locked: true, folder: 'Journal' })
		expect(toggleOf(node('Journal/Deep'))).toEqual({ state: 'on', locked: true, folder: 'Journal' })
	})

	test('the marked folder itself, a marked file and a Private note can be switched off', () => {
		expect(toggleOf(node('Journal'))).toEqual({ state: 'on', locked: false, removesProperty: false })
		expect(toggleOf(node('Notes/Plan.md'))).toEqual({ state: 'on', locked: false, removesProperty: false })
		expect(toggleOf(node('Notes/Secret.md'))).toEqual({ state: 'on', locked: false, removesProperty: true })
	})

	test('nothing in the settings folder has a switch', () => {
		const t = buildTree({ now: 0, settings: [], entries: [own('.obsidian/snippets/look.css'), own('Notes/A.md')] }, ME)
		expect(toggleOf(findNode(t, '.obsidian')!)).toEqual({ state: 'none' })
		expect(toggleOf(findNode(t, '.obsidian/snippets/look.css')!)).toEqual({ state: 'none' })
		expect(toggleOf(findNode(t, 'Notes')!)).toEqual({ state: 'off', locked: false })
	})

	test("a shared file can be marked; someone else's file and a folder of only theirs have no toggle", () => {
		expect(toggleOf(node('Notes/Open.md'))).toEqual({ state: 'off', locked: false })
		expect(toggleOf(node('Journal/Hers.md'))).toEqual({ state: 'none' })
		expect(toggleOf(node('Carls'))).toEqual({ state: 'none' })
	})
})

describe('what a toggle does', () => {
	test('marking and unmarking a folder', () => {
		expect(toggleOps(node('Notes'))).toEqual({ makePrivate: true, ops: [{ op: 'mark', kind: 'folder', target: 'Notes', level: 'hidden' }] })
		expect(toggleOps(node('Journal'))).toEqual({ makePrivate: false, ops: [{ op: 'mark', kind: 'folder', target: 'Journal', level: null }] })
	})

	test('a file is marked by its id; sharing a Private note removes its property', () => {
		expect(toggleOps(node('Notes/Open.md'))).toEqual({ makePrivate: true, ops: [{ op: 'mark', kind: 'file', target: 'NotesOpenmd', level: 'hidden' }] })
		expect(toggleOps(node('Notes/Plan.md'))).toEqual({ makePrivate: false, ops: [{ op: 'mark', kind: 'file', target: 'NotesPlanmd', level: null }] })
		expect(toggleOps(node('Notes/Secret.md'))).toEqual({ makePrivate: false, ops: [{ op: 'unproperty', path: 'Notes/Secret.md' }] })
	})

	test('nothing for a locked row or for someone else’s file', () => {
		expect(toggleOps(node('Journal/Monday.md'))).toBeNull()
		expect(toggleOps(node('Journal/Deep'))).toBeNull()
		expect(toggleOps(node('Journal/Hers.md'))).toBeNull()
	})
})

describe('confirms', () => {
	test('sharing a folder counts the files it opens, the ones that stay private, and whose files are there', () => {
		expect(shareConfirm(node('Journal'), names, ME)).toBe(
			'2 files in Journal will be visible to Basia and Carl in 30 seconds. Basia (1) also has a file here: yours will appear next to theirs.'
		)
	})

	test("sharing a Private note says it removes the property", () => {
		expect(shareConfirm(node('Notes/Secret.md'), names, ME)).toBe(
			'This removes the Private property from Secret.md. Secret.md will be visible to Basia and Carl in 30 seconds.'
		)
	})

	test("making a folder with other people's files Private says theirs stay as they are", () => {
		expect(privateConfirm(node('Journal'), names)).toBe("Basia's 1 file here stay as their owners set them. Only your files become private.")
		expect(privateConfirm(node('Notes'), names)).toBeNull()
		expect(privateConfirm(node('Notes/Open.md'), names)).toBeNull()
	})

	test('the notice for files added to a Private folder', () => {
		expect(addedNotice('Basia', 2, 'Journal')).toBe('Basia added 2 files to Journal. Your files there are still private; theirs are shared as Basia chose.')
	})
})

describe('rows and filters', () => {
	test('only expanded folders show their contents', () => {
		const top = visibleRows(root, new Set(), NO_FILTER).map((r) => r.node.path)
		expect(top).toEqual(['Carls', 'Family', 'Journal', 'Notes', 'Old', 'Fresh.md', 'Held.md', 'Unclear.png', 'Waiting.md'])
		const open = visibleRows(root, new Set(['Journal']), NO_FILTER)
		expect(open.map((r) => `${r.depth}:${r.node.path}`).slice(2, 6)).toEqual(['0:Journal', '1:Journal/Deep', '1:Journal/Hers.md', '1:Journal/Monday.md'])
	})

	test('a search keeps matches and the folders leading to them, opened', () => {
		const rows = visibleRows(root, new Set(), { ...NO_FILTER, query: 'tues' }).map((r) => r.node.path)
		expect(rows).toEqual(['Journal', 'Journal/Deep', 'Journal/Deep/Tuesday.md'])
	})

	test('a search for a folder name keeps everything in it', () => {
		const rows = visibleRows(root, new Set(), { ...NO_FILTER, query: 'deep' }).map((r) => r.node.path)
		expect(rows).toEqual(['Journal', 'Journal/Deep', 'Journal/Deep/Tuesday.md'])
	})

	test('the filter: options in one group widen it, the groups narrow each other', () => {
		// This device keeps Notes on demand and nothing of Carls.
		const modeOf = (path: string): 'keep' | 'demand' | 'skip' => (path.startsWith('Notes/') ? 'demand' : path.startsWith('Carls/') ? 'skip' : 'keep')
		const paths = (f: Partial<typeof NO_FILTER>) =>
			visibleRows(root, new Set(), { ...NO_FILTER, ...f }, modeOf)
				.filter((r) => r.node.kind === 'file')
				.map((r) => r.node.path)
		const privateOnes = ['Journal/Deep/Tuesday.md', 'Journal/Monday.md', 'Notes/Plan.md', 'Notes/Secret.md']
		const theirs = ['Carls/Read.md', 'Journal/Hers.md']
		expect(paths({ sharing: ['theirs'] })).toEqual(theirs)
		expect(paths({ sharing: ['private'] })).toEqual(privateOnes)
		const shared = paths({ sharing: ['shared'] })
		expect(shared).toContain('Notes/Open.md')
		expect(shared.some((p) => privateOnes.includes(p) || theirs.includes(p))).toBe(false)
		expect(paths({ sharing: ['private', 'theirs'] }).sort()).toEqual([...privateOnes, ...theirs].sort())
		expect(paths({ device: ['demand'] })).toEqual(['Notes/Open.md', 'Notes/Plan.md', 'Notes/Secret.md'])
		expect(paths({ device: ['skip'] })).toEqual(['Carls/Read.md'])
		expect(paths({ sharing: ['private'], device: ['demand'] })).toEqual(['Notes/Plan.md', 'Notes/Secret.md'])
		expect(paths({ sharing: ['private'], device: ['demand'], query: 'secret' })).toEqual(['Notes/Secret.md'])
		expect(paths({ device: ['keep'] })).not.toContain('Notes/Open.md')
	})
})
