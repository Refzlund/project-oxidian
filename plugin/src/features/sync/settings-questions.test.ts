/*
	──────────────────────────────
	  What the sync settings ask
	──────────────────────────────
	Mounts the real settings on happy-dom over a stand-in server, and answers their questions as a person does: with a key that is held a little
	long, after another press, after the settings were closed, and after sync has become another one.
*/

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { workHeld } from '../../shared/held-work'
import type { Device } from '@oxidian/protocol'
import { withDefaults } from '../../settings/settings'
import { DialogStandIn, dialogs, pressEnter } from '../../testing/dialog-stand-in'
import { obsidianStandIns } from '../../testing/obsidian-stand-ins'
import { compileComponent, type CompiledComponent } from '../../testing/rune-modules'
import { lend } from '../../testing/shared-process'
import { settle, useTestDom, window } from '../maths-editor/test-dom'
import type { PeopleList } from './people-rows'

useTestDom()
Object.assign(globalThis, { KeyboardEvent: window.KeyboardEvent, Text: window.Text, Comment: window.Comment, HTMLTemplateElement: window.HTMLTemplateElement })

/** What the person was told, and what the server and the device were asked to change. */
const told: string[] = []
const did: string[] = []
mock.module('obsidian', () => ({
	...obsidianStandIns,
	Modal: DialogStandIn,
	Notice: class {
		constructor(text: string) {
			told.push(text)
		}
	}
}))
const giveBack = [
	// (A question of the browser's own is one that a held Enter answers.)
	lend(globalThis, {
		confirm: (text: string) => {
			throw new Error(`the browser asks: ${text}`)
		}
	}),
	lend(window.navigator, { clipboard: { writeText: async () => {} } })
]

type Name = 'People' | 'PairPhone' | 'SyncSettings'
const pages = {} as Record<Name, CompiledComponent<Record<string, unknown>>>
beforeAll(async () => {
	for (const name of ['People', 'PairPhone', 'SyncSettings'] as const) pages[name] = await compileComponent(import.meta.dir, name)
}, 60_000)
afterAll(() => {
	Object.values(pages).forEach((page) => page.remove())
	giveBack.forEach((run) => run())
})

const old = { deviceId: 'd-old', name: 'Old laptop', kind: 'device', lastSeen: null, canRevoke: true } as const
const LIST: PeopleList = {
	admin: true,
	newPersonLinks: [{ id: 'link1', kind: 'person', expires: 'expires in 6 days' }],
	rows: [
		{ personId: 'me', name: 'Ann', admin: true, me: true, detailed: true, devices: [old], links: [], canLink: true, canRemove: false },
		{ personId: 'p-bo', name: 'Bo', admin: false, me: false, detailed: true, devices: [], links: [], canLink: true, canRemove: true }
	]
}
const phones = [{ deviceId: 'd-phone', name: 'Pixel' }] as Device[]

/** Sync as it is now. `madeOn`: the device an AI access was made on; `yaos`: YAOS is there, and Oxidian's sync isn't set up yet. */
function syncOf({ madeOn = '', yaos = false } = {}) {
	const agents = madeOn ? [{ agentId: 'a1', name: 'Claude', madeOn, ended: null, expires: Date.now() + 60_000 }] : []
	const api = {
		held: async () => ({ files: [], folders: [] }),
		noteHold: async () => 30,
		recovery: async () => ({ created: 1 }),
		cancelRecovery: async () => void did.push('cancel recovery'),
		invitePreview: async () => ({ files: 3, edit: 2, read: 0, hidden: 1 }),
		revokeDevice: async (id: string) => void did.push(`revoke ${id}`),
		removePerson: async (id: string) => void did.push(`remove ${id}`),
		call: async (path: string) => (path === 'agents' ? { agents } : (did.push(path), { ok: true }))
	}
	return {
		app: {},
		device: yaos ? null : { deviceName: 'Laptop', device: { deviceId: 'd1', personId: 'me', vault: 'v', server: 'https://sync.example' }, keys: { publicKey: 'k' } },
		engine: (yaos ? null : { api, demandDays: () => 30, deviceModes: () => [] }) as object | null,
		agents: null,
		stand: { is: 'off' },
		pendingNames: {},
		pendingInvite: '',
		pendingSetup: null,
		defaultDeviceName: () => 'Laptop',
		waitingForWifi: () => new Map(),
		networkNow: () => ({ stale: false }),
		mobileData: async () => null,
		whoAmI: async () => null,
		yaosState: async () => ({ installed: yaos, enabled: yaos }),
		yaosConflicts: () => ['a (YAOS).md'],
		removeYaos: async () => (did.push('remove yaos'), { databases: [] }),
		serverVersion: async () => null,
		people: async () => LIST,
		phones: async () => phones,
		invite: async (kind: string) => (did.push(`invite ${kind}`), 'https://sync.example/join'),
		cancelInvite: async (id: string) => void did.push(`cancel ${id}`),
		recoveryLink: async () => (did.push('new recovery'), { link: 'https://sync.example/back', created: 2 }),
		onChange: () => () => {}
	}
}

let target: HTMLElement
let sync: ReturnType<typeof syncOf>
let close = () => {}
async function open(name: Name, options?: Parameters<typeof syncOf>[0]) {
	sync = syncOf(options)
	const unmount = pages[name].mount(target, { sync, settings: { data: withDefaults(null), changed: () => {} }, yaosEnabled: !!options?.yaos })
	close = () => (unmount(), (close = () => {}))
	await settle(30)
}
beforeEach(() => {
	told.length = did.length = 0
	target = document.body.appendChild(document.createElement('div'))
})
afterEach(() => {
	;[...dialogs].forEach((dialog) => dialog.close())
	close()
	target.remove()
})

/** The button that says `label`, in the row that names `row`. */
function button(label: string, row = ''): HTMLButtonElement {
	const found = [...target.querySelectorAll('button')].filter((b) => b.textContent!.trim() === label).find((b) => b.closest('.setting-item')?.textContent?.includes(row))
	if (!found) throw new Error(`no button "${label}" at "${row}"`)
	return found
}
/** The question on screen: its title, its text and its buttons. */
const asked = () => dialogs.map(({ title, contentEl }) => [title, contentEl.querySelector('p')!.textContent, ...[...contentEl.querySelectorAll('button')].map((b) => b.textContent)])

const phoneList = async () => (button('Show', 'Paired phones').click(), settle(20))

describe.each([
	['a join link for a new person', 'People', {}, ['Join link', 'Invite a person'], ['Create the join link?', "Someone you invite now would see 2 of the vault's 3 shared files (2 to edit); 1 would be hidden from them.", 'Cancel', 'Create it'], 'invite person'],
	['cancelling a join link', 'People', {}, ['Cancel', 'Unused join link'], ['Cancel this join link?', 'It stops working at once.', 'Keep it', 'Cancel the link'], 'cancel link1'],
	['shutting a device out', 'People', {}, ['Shut out', 'Old laptop'], ['Shut out "Old laptop"?', "It stops syncing at once and can't sign in again. Files already on it stay there.", 'Cancel', 'Shut out'], 'revoke d-old'],
	['removing a person', 'People', {}, ['Remove', 'Bo'], ['Remove Bo?', 'Their devices stop syncing at once, and their shared files become yours.', 'Cancel', 'Remove'], 'remove p-bo'],
	['removing a phone', 'PairPhone', {}, ['Remove', 'Pixel'], ['Remove "Pixel"?', 'The app stops getting notes at once; its widgets go empty.', 'Cancel', 'Remove'], 'revoke d-phone'],
	['a new recovery link', 'SyncSettings', {}, ['Make a new one', 'Recovery link'], ['Make a new recovery link?', 'The one you made before stops working.', 'Cancel', 'Make a new one'], 'new recovery'],
	['cancelling the recovery link', 'SyncSettings', {}, ['Cancel it', 'Recovery link'], ['Cancel your recovery link?', 'It stops working at once.', 'Keep it', 'Cancel the link'], 'cancel recovery'],
	['removing YAOS', 'SyncSettings', { yaos: true }, ['Remove YAOS', 'Turn YAOS off'], ['Turn YAOS off and remove it from this device?', '1 YAOS conflict files are still in the vault. Make sure it has finished syncing and the vault is backed up.', 'Cancel', 'Remove YAOS'], 'remove yaos']
] as const)('%s', (_, page, options, [label, row], question, done) => {
	/** Opens the page, and presses the button with Enter. */
	async function press() {
		await open(page, options)
		if (page === 'PairPhone') await phoneList()
		button(label, row).focus()
		pressEnter()
		await settle(20)
	}
	const YES = question[3]

	test('is asked about once, whatever is pressed meanwhile, and a held Enter answers nothing', async () => {
		await open(page, options)
		if (page === 'PairPhone') await phoneList()
		const pressed = button(label, row)
		pressed.focus()
		pressEnter()
		pressed.click()
		await settle(20)
		for (let i = 0; i < 3; i++) pressEnter(true)
		pressed.click()
		await settle(20)
		expect([asked(), did]).toEqual([[[...question]], []])
		// (On the no, where the question came some time after the press.)
		expect(document.activeElement!.textContent).toBe(row === 'Invite a person' ? 'Cancel' : YES)
		dialogs[0].press(YES)
		await settle(30)
		expect([dialogs.length, did]).toEqual([0, [done]])
	})

	test('a no changes nothing, and it can be asked again', async () => {
		await press()
		dialogs[0].press(question[2])
		await settle(20)
		expect([did, told, button(label, row).disabled]).toEqual([[], [], false])
	})
})

test('the AI access that was made on a device is asked about once that is shut out, with the focus on the no', async () => {
	await open('People', { madeOn: 'd-old' })
	button('Shut out', 'Old laptop').click()
	await settle(20)
	pressEnter()
	await settle(20)
	expect([asked(), did, document.activeElement!.textContent]).toEqual([
		[['End it too?', 'AI access was given on "Old laptop": "Claude". Whoever has that device may have its key, which still works.', 'Cancel', 'End it']],
		['revoke d-old'],
		'Cancel'
	])
	// Sync has stopped meanwhile: the key would go on working, so it is ended all the same.
	sync.engine = null
	dialogs[0].press('End it')
	await settle(20)
	expect([did, told.slice(0, 2)]).toEqual([['revoke d-old', 'agents/a1/end'], ['"Old laptop" is shut out.', 'Ended "Claude".']])
})

describe('a yes that comes late', () => {
	test.each([
		['stopped', null],
		['another one', { api: {} }]
	])('sync is %s by then: nothing is changed, which is said', async (_, engine) => {
		for (const [page, label, row] of [['People', 'Remove', 'Bo'], ['People', 'Shut out', 'Old laptop'], ['PairPhone', 'Remove', 'Pixel'], ['SyncSettings', 'Cancel it', 'Recovery link']] as const) {
			await open(page)
			if (page === 'PairPhone') await phoneList()
			told.length = 0
			button(label, row).click()
			await settle(20)
			sync.engine = engine
			dialogs[0].press(asked()[0][3]!)
			await settle(20)
			expect([did, told]).toEqual([[], [expect.stringContaining('nothing was changed, as sync was stopped or started again before you answered.')]])
			close()
		}
	})

	test('the settings are closed by then: the person who was named is removed, but no recovery link is made that nobody would see', async () => {
		await open('People')
		button('Remove', 'Bo').click()
		await settle(20)
		close()
		dialogs[0].press('Remove')
		await settle(20)
		expect([did, told]).toEqual([['remove p-bo'], []])

		await open('SyncSettings')
		button('Make a new one', 'Recovery link').click()
		await settle(20)
		close()
		dialogs[0].press('Make a new one')
		await settle(20)
		expect([did, told]).toEqual([['remove p-bo'], ['Sync: the settings were closed before you answered, so your recovery link is still the one from before.']])
	})
})

test('what is typed to join, a recovery link that is shown only once, and a code for a phone are held while the page has them', async () => {
	await open('SyncSettings', { yaos: true })
	expect(workHeld()).toEqual([])
	const field = [...target.querySelectorAll('input')].find((input) => input.type === 'text' || input.type === '')!
	field.value = 'https://sync.example'
	field.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event)
	expect(workHeld()).toEqual(['what was typed to set sync up'])
	close()
	expect(workHeld()).toEqual([])

	await open('SyncSettings')
	expect(workHeld()).toEqual([])
	button('Make a new one', 'Recovery link').click()
	await settle(20)
	// (The question, and what it is about: it goes on if the page is closed.)
	expect(workHeld().sort()).toEqual(['a question', 'something of sync'])
	dialogs[0].press('Make a new one')
	await settle(20)
	expect(workHeld()).toEqual(['a new recovery link'])
	close()
	expect(workHeld()).toEqual([])
})
