import { expect, test } from 'bun:test'
import { SyncError } from '@oxidian/protocol'
import type { HeldFile } from '@oxidian/sync-client'
import { AGENT_MADE, describeHeld, groupText, heldGroups, shareAll, shareAllQuestion, sharedText, shareWarning } from './held'

const file = (over: object) => ({ fileId: 'f', path: 'Pics/a.png', reason: 'waiting' as const, device: "Arthur's phone", embedded: true, ...over })

test('why a file is held, and the warning before sharing an attachment nothing embeds', () => {
	expect(describeHeld(file({}))).toContain("waiting for the edits made on Arthur's phone")
	expect(describeHeld(file({ reason: 'held', device: null }))).toContain('A change by someone else, or by an AI of yours')
	const unshown = file({ reason: 'held', device: null, embedded: false, unshown: true })
	expect(describeHeld(unshown)).toStartWith('Oxidian finds no note of yours that shows this file')
	expect(shareWarning(unshown)).toBe("It isn't a note, so others get it at once, as far as your rules let them.")
	expect(shareWarning(file({ path: 'a.md' }))).toBeNull()
	expect(shareWarning(file({ embedded: false }))).toBe(
		'The note that embeds this never arrived. It will follow your rules, and with none everyone gets it, at once.'
	)
})

const made = (path: string, agentId = 'a1', name = 'Claude'): HeldFile => ({ fileId: path, path, reason: 'agent-made', device: null, embedded: true, agent: { agentId, name } })

test('what an AI made is listed by its access, apart from the rest', () => {
	const other = file({ reason: 'held', device: null })
	const { groups, rest } = heldGroups([made('a.md'), other, made('b.md', 'a2', 'Helper'), made('c.md'), { ...made('d.md'), agent: undefined }])
	expect(rest).toEqual([other])
	expect(groups.map((g) => [g.title, g.files.map((f) => f.path)])).toEqual([
		['Made with “Claude”', ['a.md', 'c.md']],
		['Made with “Helper”', ['b.md']],
		['Made by an AI', ['d.md']]
	])
	expect(describeHeld(made('a.md'))).toBe(AGENT_MADE)
	expect(groupText(1)).toBe(AGENT_MADE)
	for (const text of [AGENT_MADE, groupText(2)]) expect(text).toContain('pictures in it that the AI made and that wait too are shared')
	expect(groupText(2)).toStartWith("Others don't see these files yet. An AI that has your Private files made them.")
})

test('files that were moved where Oxidian didn’t see it are listed together, with one plain reason', () => {
	const moved = (path: string): HeldFile => ({ fileId: path, path, reason: 'was-closed', device: null, embedded: false })
	const { groups, rest } = heldGroups([moved('Open/a.md'), made('b.md'), moved('Open/c.png')])
	expect(rest).toEqual([])
	expect(groups.map((g) => [g.title, g.files.map((f) => f.path)])).toEqual([
		['Moved, copied or backed up', ['Open/a.md', 'Open/c.png']],
		['Made with “Claude”', ['b.md']]
	])
	expect(groups[0].why).toBe("These may be files that others couldn't see, moved or put back here, or copies or backups of some. So others don't see them until you share them. To keep the folder they're in from others, mark it Private in the Sharing view.")
	expect(describeHeld(moved('Open/a.md'))).toBe("This may be a file that others couldn't see, moved or put back here, or a copy or a backup of one. So others don't see it until you share it.")
	expect(heldGroups([moved('Open/a.md')]).groups[0].why).toBe(describeHeld(moved('Open/a.md')))
	expect([moved('Open/a.md'), moved('Open/c.png')].map(shareWarning)).toEqual([null, "It isn't a note, so others get it at once."])
})

test('new files that no note is known of are listed together, and say when others get them and what sharing does', () => {
	const unclear = (path: string): HeldFile => ({ ...file({ path, fileId: path, embedded: false, unclear: true }) })
	const { groups, rest } = heldGroups([unclear('Pics/a.png'), file({ path: 'c.png' }), unclear('Pics/b.png')])
	expect(rest.map((f) => f.path)).toEqual(['c.png'])
	expect(groups.map((g) => [g.title, g.files.map((f) => f.path)])).toEqual([['New, and no note is known of', ['Pics/a.png', 'Pics/b.png']]])
	expect(groups[0].why).toBe(
		"These files are new, and Oxidian can't tell which notes they belong to, as sync stopped soon after they came. Others get each of them when a note of yours that they can see shows it, or when you share it."
	)
	const one = "This file is new, and Oxidian can't tell which note it belongs to, as sync stopped soon after it came. Others get it when a note of yours that they can see shows it, or when you share it."
	expect([describeHeld(unclear('a.png')), heldGroups([unclear('a.png')]).groups[0].why]).toEqual([one, one])
	// Its device is waited for no more, and it may be in a note: neither is said.
	for (const text of [groups[0].why, one]) expect(text).not.toContain('waiting for the edits')
	expect(shareWarning(unclear('a.png'))).toBe("It isn't a note, so others get it at once, as far as your rules let them.")
	expect(shareAllQuestion(groups[0].files)).toBe('Share the 2 files listed here, as they are now? Others get them at once.')
})

test('sharing all: those listed and no other, and one that is refused stops none', async () => {
	const asked: string[] = []
	const tried = await shareAll(['a.md', 'b.md', 'c.md'].map((path) => made(path)), async (id) => {
		asked.push(id)
		if (id === 'b.md') throw new SyncError('forbidden')
	})
	expect(asked).toEqual(['a.md', 'b.md', 'c.md'])
	expect([tried.done, tried.open.map((o) => o.file)].map((files) => files.map((f) => f.path))).toEqual([['a.md', 'c.md'], ['b.md']])
})

test('the server out of reach: no further file is tried', async () => {
	let asked = 0
	const tried = await shareAll(['a.md', 'b.md', 'c.md'].map((path) => made(path)), async (id) => {
		asked++
		if (id === 'b.md') throw new SyncError('network')
	})
	expect([asked, tried.open.map((o) => o.file.path)]).toEqual([2, ['b.md', 'c.md']])
})

test('what came of it goes by what still waits, not by the error (mutant: a lost answer said to be "not shared")', () => {
	const files = ['a.md', 'b.md', 'c.md'].map((path) => made(path))
	const lost = { done: [files[0]], open: files.slice(1).map((file) => ({ file, error: new Error('No connection.') })) }
	expect(sharedText({ done: files, open: [] }, new Set())).toEqual({ text: '3 files are shared as they are now. Others get them after about 30 seconds.', stays: false })
	expect(sharedText(lost, new Set(['c.md']))).toEqual({
		text: "a.md is shared as it is now. Others get it after about 30 seconds. Still held back: c.md (No connection). Not held back any more, though the server's answer never said so: b.md. Take it that others get it.",
		stays: true
	})
	expect(sharedText(lost, null)).toEqual({
		text: 'a.md is shared as it is now. Others get it after about 30 seconds. Nobody can say yet whether these were shared: b.md and c.md (No connection). Take it that others get them.',
		stays: true
	})
	// Each with its own reason (mutant: the last one's for all).
	const two = { done: [], open: [{ file: files[0], error: new Error('Not yours.') }, { file: files[1], error: new Error('No connection.') }] }
	expect(sharedText(two, new Set(['a.md'])).text).toStartWith('Still held back: a.md (Not yours). Not held back any more')
	// Said to be shared, and listed all the same.
	expect(sharedText({ done: [files[0]], open: [] }, new Set(['a.md']))).toEqual({ text: 'Still held back: a.md.', stays: true })
})

test('notes wait half a minute, other files are there at once: asked before, and said after', () => {
	const [note, table, picture] = [made('a.md'), made('salaries.csv'), { ...made('b.png'), embedded: false }]
	expect([note, table, picture].map(shareWarning)).toEqual([null, "It isn't a note, so others get it at once.", "It isn't a note, so others get it at once."])
	expect(shareAllQuestion([note, note])).toBe('Share the 2 files listed here, as they are now? Others get them after about 30 seconds.')
	expect(shareAllQuestion([note, table])).toBe('Share the 2 files listed here, as they are now? Others get the notes after about 30 seconds, the other files at once.')
	expect(shareAllQuestion([table, picture])).toBe('Share the 2 files listed here, as they are now? Others get them at once.')
	expect(sharedText({ done: [table], open: [] }, new Set()).text).toBe('salaries.csv is shared as it is now. Others get it at once.')
})
