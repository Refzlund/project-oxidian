/*
	──────────────────────────────
	  "Held back from others", rendered
	──────────────────────────────
	Mounts the real list on happy-dom over a stand-in server, and shares as a person does.
*/

import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { SyncError } from '@oxidian/protocol'
import type { HeldFile } from '@oxidian/sync-client'
import type { MarkedFolder, UnreadNote } from '@oxidian/protocol'
import { compileComponent, type CompiledComponent } from '../../testing/rune-modules'
import { settle, useTestDom, window } from '../maths-editor/test-dom'
import type { SyncController } from './index'

useTestDom()
Object.assign(globalThis, { Text: window.Text, Comment: window.Comment, HTMLTemplateElement: window.HTMLTemplateElement })

const made = (path: string, name = 'Claude'): HeldFile => ({ fileId: path, path, reason: 'agent-made', device: null, embedded: true, agent: { agentId: name, name } })

/** What the server holds back, what it was told to share, and what it refuses. */
let held: HeldFile[]
let folders: MarkedFolder[]
let unread: UnreadNote[]
let released: string[]
let refuses: string | null
/** The file whose answer gets lost after it was shared, and whether the list can't be asked for either. */
let loses: string | null
let unreachable: boolean
/** What the question said, and what happens while it's on screen. */
let asked: string[]
let whileAsked: () => void
let yes: boolean

let list: CompiledComponent<{ sync: SyncController }>
let target: HTMLElement
let unmount: () => void
const confirmBefore = globalThis.confirm

beforeAll(async () => {
	list = await compileComponent(import.meta.dir, 'HeldFiles')
}, 60_000)
afterAll(() => {
	list.remove()
	globalThis.confirm = confirmBefore
})
beforeEach(async () => {
	held = [made('a.md'), made('b.md'), made('c.md'), made('hers.md', 'Helper')]
	folders = []
	unread = []
	released = []
	refuses = loses = null
	unreachable = false
	asked = []
	whileAsked = () => {}
	yes = true
	globalThis.confirm = (text) => (asked.push(text!), whileAsked(), yes)
	const api = {
		held: async () => {
			if (unreachable) throw new SyncError('network')
			return { files: [...held], folders: [...folders], unread: [...unread] }
		},
		setPathSetting: async (_kind: string, folder: string, level: string | null) => {
			released.push(`${folder} ${level}`)
			folders = folders.filter((f) => f.folder !== folder)
		},
		release: async (id: string) => {
			released.push(id)
			if (id === refuses) throw new Error('The server had a problem.')
			held = held.filter((f) => f.fileId !== id)
			if (id === loses) throw new SyncError('network')
		}
	}
	target = document.createElement('div')
	document.body.append(target)
	unmount = list.mount(target, { sync: { engine: { api }, agents: null } as unknown as SyncController })
	await settle(20)
})
afterEach(() => {
	unmount()
	target.remove()
})

const text = () => target.textContent!.replace(/\s+/g, ' ')
const buttons = (label: string) => [...target.querySelectorAll('button')].filter((b) => b.textContent!.trim() === label)
const press = async (label: string) => {
	buttons(label)[0].click()
	await settle(30)
}

test('all of one access at once: their number on the button, those listed and no other', async () => {
	expect(text()).toContain('Made with “Claude”')
	// One alone has its own button only.
	expect([...target.querySelectorAll('button')].filter((b) => b.textContent!.startsWith('Share all')).map((b) => b.textContent)).toEqual(['Share all 3'])
	// One more arrives before it's pressed, and one while the person is asked (mutant: asking the server for the list again).
	held.push(made('before.md'))
	whileAsked = () => void held.push(made('meanwhile.md'))
	await press('Share all 3')
	expect(asked).toEqual(['Share the 3 files listed here, as they are now? Others get them after about 30 seconds.'])
	expect(released).toEqual(['a.md', 'b.md', 'c.md'])
	// They're listed then, to be looked at first.
	expect(text()).toContain('before.md')
	expect(text()).toContain('meanwhile.md')
	expect(buttons('Share all 2')).toHaveLength(1)
})

test('one that is refused stops none of the others, and stays there, named', async () => {
	refuses = 'b.md'
	await press('Share all 3')
	expect(released).toEqual(['a.md', 'b.md', 'c.md'])
	expect(text()).toContain('2 files are shared as they are now. Others get them after about 30 seconds. Still held back: b.md (The server had a problem).')
	expect(buttons('Share now')).toHaveLength(2)
	refuses = null
	await press('Share now')
	expect(text()).not.toContain('Still held back')
})

test('an answer that gets lost: what the server lists afterwards is what is said (mutant: saying it before asking)', async () => {
	loses = 'b.md'
	await press('Share all 3')
	expect(released).toEqual(['a.md', 'b.md'])
	expect(text()).toMatch(/Still held back: c\.md \(.+\)\. Not held back any more, though the server's answer never said so: b\.md\. Take it that others get it\./)
	expect(text()).not.toMatch(/Still held back: [^(]*b\.md/)
	// Two rows are left: c.md, and the other access's.
	expect(buttons('Share now')).toHaveLength(2)
})

test('and where the list can not be asked for either, nobody can say: the old list stays, less what is known to be shared', async () => {
	loses = 'b.md'
	whileAsked = () => void (unreachable = true)
	await press('Share all 3')
	expect(text()).toMatch(/a\.md is shared as it is now\..* Nobody can say yet whether these were shared: b\.md and c\.md \(.+\)\. Take it that others get them\./)
	expect(buttons('Share now')).toHaveLength(3)
	unreachable = false
	await press('Refresh')
	expect(text()).not.toContain('Nobody can say')
	expect(buttons('Share now')).toHaveLength(2)
})

test('one file alone: the same after a lost answer, and one that is no note is asked about first', async () => {
	held = [made('plan.csv'), made('z.md')]
	await press('Refresh')
	yes = false
	await press('Share now')
	expect(asked).toEqual(["plan.csv\n\nIt isn't a note, so others get it at once.\n\nShare it now?"])
	expect(released).toEqual([])
	yes = true
	loses = 'plan.csv'
	await press('Share now')
	expect(text()).toContain("Not held back any more, though the server's answer never said so: plan.csv.")
	expect(buttons('Share now')).toHaveLength(1)
	await press('Share now')
	// A note is shared without a question.
	expect(asked).toHaveLength(2)
	expect(released).toEqual(['plan.csv', 'z.md'])
})

test('while the list is fetched again nothing can be shared: it would come back as held', async () => {
	buttons('Refresh')[0].click()
	await Promise.resolve()
	expect(buttons('Share all 3')[0].disabled).toBe(true)
	await settle(30)
	expect(buttons('Share all 3')[0].disabled).toBe(false)
})

test('folders that are Private under a new name: with nothing else in the list too, and one press takes the marks off, or keeps them', async () => {
	held = []
	folders = [{ folder: 'Journal', was: 'Diary' }, { folder: 'Trip', was: 'Travel' }, { folder: 'Work/Me', was: 'Job/Me' }]
	await press('Refresh')
	expect(text()).toContain('Private under a new name')
	expect(text()).toContain('It was “Diary” before.')
	await press('Keep it Private')
	expect(released).toEqual(['Journal hidden'])
	yes = false
	await press('Share all 2')
	expect(asked).toEqual(['Take the Private mark off “Trip” and “Work/Me”? Others get what is in them after about 30 seconds, except what has a Private mark of its own.'])
	expect(released).toHaveLength(1)
	yes = true
	await press('Share all 2')
	expect(released.slice(1)).toEqual(['Trip null', 'Work/Me null'])
	expect(text()).toBe('')
})

test('not confirmed, nothing is shared', async () => {
	yes = false
	await press('Share all 3')
	expect(released).toEqual([])
	expect(buttons('Share all 3')).toHaveLength(1)
})

test('notes that others don’t get as their properties can’t be read are listed with why, and there is nothing to share there', async () => {
	held = []
	unread = [
		{ fileId: 'n1', path: 'Trip.md', why: 'says-private' },
		{ fileId: 'n2', path: 'Plan.md', why: 'says-private' },
		{ fileId: 'n3', path: 'Menu.md', why: 'as-it-was' },
		{ fileId: 'n4', path: 'Off.md', why: 'off-top' },
		{ fileId: 'n5', path: 'Long.md', why: 'long-link' }
	]
	await press('Refresh')
	expect(text()).toContain("The properties of these notes can't be read, and a line in each says Private.")
	expect(text()).toContain("The properties of this note can't be read. So others don't get it yet, or only those who had it before.")
	expect(text()).toContain("This note says Private, but the properties aren't at the top of the note.")
	expect(text()).toContain('A link in this note is too long to read.')
	for (const path of ['Trip.md', 'Plan.md', 'Menu.md', 'Off.md', 'Long.md']) expect(text()).toContain(path)
	expect(text().match(/or the second --- is missing/g)).toHaveLength(2)
	expect(buttons('Open')).toHaveLength(5)
	expect(buttons('Share now')).toHaveLength(0)
})
