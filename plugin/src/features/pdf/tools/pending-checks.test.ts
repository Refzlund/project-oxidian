import { describe, expect, mock, test } from 'bun:test'
import '../../../testing/obsidian-dom'
import { FakeFile, fakeApp } from './fake-app'

const notices: { text: string; duration?: number }[] = []
mock.module('obsidian', () => ({
	TFile: FakeFile,
	Notice: class {
		constructor(message: string | DocumentFragment, duration?: number) {
			notices.push({ text: typeof message === 'string' ? message : (message.textContent ?? ''), duration })
		}
		hide() {}
	},
	Modal: class {},
	normalizePath: (path: string) => path,
	FuzzySuggestModal: class {},
	Platform: { isMobile: false },
	requestUrl: async () => ({ arrayBuffer: new ArrayBuffer(0) })
}))

const { deletedFrom, loadPending, noPending, owedChanges, pendingPaths, readPendingChecks, registerPendingChecks, renamedIn, settled, updatePending, withChange, withoutGone } = await import('./pending-checks')

/** A page change to record: page 1 deleted. */
const drop = { pdf: 'Papers/Paper.pdf', remap: [null, 1, 2] }

describe('what notes kept on demand still owe', () => {
	test('a change is recorded only when some note owes it, and every note owed something owes it too', () => {
		expect(withChange(noPending(), drop, [])).toEqual(noPending())
		const one = withChange(noPending(), drop, ['A.md'])
		expect(one).toEqual({ changes: [{ id: 1, ...drop }], notes: { 'A.md': 1 }, next: 2 })
		// A later change, on another PDF, that left nothing new: A still owes it, after the first.
		const two = withChange(one, { pdf: 'Other.pdf', remap: [2, 1] }, [])
		expect(owedChanges(two, 'A.md').map((change) => change.id)).toEqual([1, 2])
		// A note left again keeps the earlier change it owes; a new one owes from now on.
		const three = withChange(two, drop, ['A.md', 'B.md'])
		expect(three.notes).toEqual({ 'A.md': 1, 'B.md': 3 })
		expect(owedChanges(three, 'B.md').map((change) => change.id)).toEqual([3])
		expect(pendingPaths(three)).toEqual(['A.md', 'B.md'])
	})

	test('a note done through a change owes nothing more, or the change made meanwhile; changes no note owes go', () => {
		const state = withChange(withChange(noPending(), drop, ['A.md']), drop, ['B.md'])
		expect(settled(state, ['A.md'])).toEqual({ changes: [{ id: 2, ...drop }], notes: { 'B.md': 2 }, next: 3 })
		// Checked through change 1 while change 2 was made: it still owes change 2.
		expect(settled(state, ['A.md'], 1).notes).toEqual({ 'A.md': 2, 'B.md': 2 })
		// B owes nothing through change 1, so it is left as it was.
		expect(settled(state, ['B.md'], 1)).toBe(state)
		expect(settled(state, ['A.md', 'B.md'])).toEqual({ changes: [], notes: {}, next: 3 })
	})

	test('renames carry the notes, the PDF, the files pages went to and whole-file links; a folder carries all under it', () => {
		const state = withChange(noPending(), { pdf: 'Papers/Paper.pdf', remap: [1, 1], newFiles: [null, 'Papers/Part 2.pdf'], wholeFile: 'Papers/Part 1.pdf' }, ['Notes/A.md'])
		expect(renamedIn(state, 'Notes/A.md', 'Notes/B.md').notes).toEqual({ 'Notes/B.md': 1 })
		expect(renamedIn(state, 'Papers/Part 2.pdf', 'Papers/Chapter 2.pdf').changes[0].newFiles).toEqual([null, 'Papers/Chapter 2.pdf'])
		const folder = renamedIn(state, 'Papers', 'Library')
		expect(folder.changes[0]).toMatchObject({ pdf: 'Library/Paper.pdf', newFiles: [null, 'Library/Part 2.pdf'], wholeFile: 'Library/Part 1.pdf' })
		// A path that only starts the same isn't under the folder.
		expect(renamedIn(state, 'Notes/A', 'Notes/X')).toBe(state)
		expect(renamedIn(state, 'Elsewhere.md', 'Moved.md')).toBe(state)
	})

	test('a deleted note, or a folder of them, owes nothing; so does one no longer in the vault', () => {
		const state = withChange(noPending(), drop, ['Notes/A.md', 'Notes/Deep/B.md', 'Other.md'])
		expect(pendingPaths(deletedFrom(state, 'Notes/A.md'))).toEqual(['Notes/Deep/B.md', 'Other.md'])
		expect(pendingPaths(deletedFrom(state, 'Notes'))).toEqual(['Other.md'])
		expect(pendingPaths(withoutGone(state, (path) => path === 'Other.md'))).toEqual(['Other.md'])
	})

	test('what local storage held is read keeping only well-formed entries', () => {
		const read = readPendingChecks({
			changes: [{ id: 4, pdf: 'P.pdf', remap: [null, 1] }, { id: 'x', pdf: 'P.pdf', remap: [] }, { id: 5, pdf: 'P.pdf', remap: [0] }],
			notes: { 'A.md': 4, 'B.md': 'soon' },
			next: 2
		})
		expect(read).toEqual({ changes: [{ id: 4, pdf: 'P.pdf', remap: [null, 1] }], notes: { 'A.md': 4 }, next: 5 })
		expect(readPendingChecks('nonsense')).toEqual(noPending())
	})

	test('kept in this device’s local storage, and cleared there when nothing is owed', () => {
		const v = fakeApp({})
		updatePending(v.app as never, (state) => withChange(state, drop, ['A.md']))
		expect(loadPending(v.app as never).notes).toEqual({ 'A.md': 1 })
		updatePending(v.app as never, (state) => settled(state, ['A.md']))
		expect(v.app.loadLocalStorage('oxidian-pdf-pending-link-checks')).toBeNull()
	})
})

describe('registering', () => {
	/** A plugin stand-in that records what is registered. */
	function plugin(v: ReturnType<typeof fakeApp>) {
		const handlers: Record<string, (file: { path: string }, old?: string) => void> = {}
		const commands: { id: string; name: string; callback(): void }[] = []
		let ready: (() => void) | undefined
		const app = Object.assign(v.app, {
			workspace: { ...v.app.workspace, onLayoutReady: (callback: () => void) => (ready = callback) }
		})
		Object.assign(app.vault, { on: (name: string, handler: (file: { path: string }, old?: string) => void) => ((handlers[name] = handler), { name }) })
		return {
			plugin: { app, registerEvent: () => {}, addCommand: (command: (typeof commands)[number]) => commands.push(command) },
			handlers,
			commands,
			ready: () => ready?.()
		}
	}

	test('pending checks follow renames and deletes, a command checks them, and start-up offers them again', async () => {
		const v = fakeApp({ 'Notes/A.md': '---\n---\n', 'Notes/B.md': '---\n---\n' })
		updatePending(v.app as never, (state) => withChange(state, drop, ['Notes/A.md', 'Notes/B.md', 'Notes/Gone.md']))
		const { plugin: stand, handlers, commands, ready } = plugin(v)
		registerPendingChecks(stand as never)
		handlers.rename({ path: 'Notes/A2.md' }, 'Notes/A.md')
		handlers.delete({ path: 'Notes/B.md' })
		expect(pendingPaths(loadPending(v.app as never))).toEqual(['Notes/A2.md', 'Notes/Gone.md'])
		expect(commands.map((command) => command.name)).toEqual(['PDF tools: Check notes kept on demand'])
		// At start-up, a note no longer in the vault is dropped, and the rest are offered.
		v.rename('Notes/A.md', 'Notes/A2.md')
		notices.length = 0
		ready()
		await Bun.sleep(50)
		expect(pendingPaths(loadPending(v.app as never))).toEqual(['Notes/A2.md'])
		expect(notices.map((notice) => notice.duration)).toEqual([0])
		expect(notices[0].text).toContain('1 note kept on demand on this device hasn’t followed page changes')
	})
})
