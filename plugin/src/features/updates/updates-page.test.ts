import { afterAll, beforeAll, expect, test } from 'bun:test'
import { compileComponent, type CompiledComponent } from '../../testing/rune-modules'
import { useTestDom, window } from '../maths-editor/test-dom'
import type { SyncStand } from '../sync/stand'
import { comingText } from './coming'
import type { CheckResult } from './updater'

/*
	What a person reads about updates and about sync: the real Updates page, and the real Status part of the Sync page, compiled for
	bun and mounted on happy-dom.
*/

useTestDom()

let updatesPage: CompiledComponent<Record<string, unknown>>
let statusPage: CompiledComponent<Record<string, unknown>>
beforeAll(async () => {
	const page = window as unknown as Record<string, unknown>
	Object.assign(globalThis, { Text: page.Text, Comment: page.Comment, HTMLTemplateElement: page.HTMLTemplateElement, HTMLMediaElement: page.HTMLMediaElement, HTMLInputElement: page.HTMLInputElement })
	updatesPage = await compileComponent(import.meta.dir, 'UpdatesSettings')
	statusPage = await compileComponent(`${import.meta.dir}/../sync`, 'SyncStatus')
}, 60_000)
afterAll(() => {
	updatesPage.remove()
	statusPage.remove()
})

/** Each setting on the page by its name: what it says, and its buttons, of which the one called `press` is pressed. */
function read(component: CompiledComponent<Record<string, unknown>>, props: Record<string, unknown>, press?: string) {
	const doc = window.document as unknown as Document
	const target = doc.createElement('div')
	doc.body.appendChild(target)
	const unmount = component.mount(target, props)
	const rows = new Map(
		[...target.querySelectorAll('.setting-item')].map((row) => [
			row.querySelector('.setting-item-name')!.textContent!,
			{ says: row.querySelector('.setting-item-description')?.textContent ?? null, buttons: [...row.querySelectorAll('button')] as HTMLButtonElement[] }
		])
	)
	if (press) [...target.querySelectorAll('button')].find((button) => button.textContent === press)!.click()
	unmount()
	target.remove()
	return rows
}

/** The Updates page of someone who isn't an admin, after a check that ended so, with sync standing so. */
function updates(last: CheckResult | null, stand: SyncStand, doing = '') {
	const rows = read(updatesPage, {
		updates: { onChange: () => () => {}, last, doing, lastCheck: 0, serverStatus: '', serverResult: null, coming: () => comingText(stand, { auto: true, admin: false }) },
		settings: { data: { updates: { auto: true, githubTokenSecret: '', serverRepo: '' } } },
		sync: { device: null, stand },
		version: '0.16.0',
		app: {}
	})
	const row = rows.get('Check for updates')!
	return { says: row.says, button: row.buttons[0].textContent, sync: rows.get('Sync on this device')!.says }
}

test('an update left to the admins: the page says how it gets here as sync stands now, and whether sync runs at all', () => {
	const found: CheckResult = { kind: 'available', version: '0.17.0', reason: null }
	expect(updates(found, { kind: 'first', done: 312, total: 5400, more: false })).toEqual({
		says: "Version 0.17.0 is available (you have 0.16.0). It comes through sync once a device of one of your vault's admins has installed it, and sync is still bringing the vault to this device for the first time (312 of 5,400 files). To have it on this device now, press Update now.",
		button: 'Update now',
		sync: 'On, and still bringing the vault to this device for the first time (312 of 5,400 files). It goes on where it stopped whenever Obsidian is open. What you change here may wait until then.'
	})
	const removed = updates(found, { kind: 'off', code: 'revoked' })
	expect(removed.says).not.toContain('sync')
	expect(removed.sync).toStartWith('Not syncing: this device was removed from the vault.')
})

test("an update that didn't go in reads as that, not as a check that failed, and can be tried again; one under way says what it is on", () => {
	const failed = updates({ kind: 'failed', message: 'No space left on device.', version: '0.17.0' }, { kind: 'on' })
	expect([failed.says, failed.button]).toEqual(["Couldn't update to 0.17.0 (you have 0.16.0): No space left on device.", 'Try again'])
	const unchecked = updates({ kind: 'failed', message: 'offline' }, { kind: 'on' })
	expect([unchecked.says, unchecked.button]).toEqual(["Couldn't check: offline", 'Check now'])
	expect(updates(null, { kind: 'on' }, 'Downloading 0.17.0…').says).toBe('Downloading 0.17.0…')
})

test("sync that couldn't start, or waits for the server's word, isn't said to be starting: the Sync page says why, and offers to try again", () => {
	const pressed: string[] = []
	const status = (stand: SyncStand, press?: string) =>
		read(
			statusPage,
			{
				sync: { stand, progress: null, whoAmI: async () => null, begin: async () => void pressed.push('begin'), goOn: async () => void pressed.push('goOn') },
				device: { deviceName: 'Phone', device: { server: 'https://s.dev', vault: 'v' } },
				serverVersion: null,
				busy: false,
				run: (action: () => Promise<void>) => action()
			},
			press
		).get('Sync')!
	expect(status({ kind: 'starting' })).toEqual({ says: 'Starting…', buttons: [] })
	const failed = status({ kind: 'not-started', problem: 'no database' })
	expect(failed.says).toStartWith("Off: sync couldn't start on this device (no database), so nothing is sent from it or comes to it.")
	const waits = status({ kind: 'waits', problem: 'Failed to fetch' })
	expect(waits.says).toStartWith('Waiting for your server (Failed to fetch). This folder came with a join link')
	const install: SyncStand = { kind: 'installing', by: 'app', givenUp: false, you: 'Arthur' }
	const installing = status(install, 'Try again')
	for (const { buttons } of [failed, waits, installing]) expect(buttons.map((b) => b.textContent)).toEqual(['Try again'])

	expect(status({ ...install, givenUp: true }).buttons.map((b) => b.textContent)).toEqual(['Try again', 'Go on as Arthur'])

	// Where it asks whose the folder is, the one button says as whom it goes on.
	const asks: SyncStand = { kind: 'whose', link: { is: 'usable', person: 'Basia', vault: null }, you: 'Arthur' }
	const { says, buttons } = status(asks, 'Go on as Arthur')
	expect(says).toStartWith('Not syncing: this folder has a join link for Basia, while this device syncs the vault as Arthur.')
	expect([buttons.map((b) => b.textContent), pressed]).toEqual([['Go on as Arthur'], ['begin', 'goOn']])
})
