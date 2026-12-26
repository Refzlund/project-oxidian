import { expect, test } from 'bun:test'
import type { SyncStand } from '../sync/stand'
import { comingText, installsByItself } from './coming'

const member = { auto: true, admin: false }
const NOW = 'To have it on this device now, press Update now.'
const FIRST: SyncStand = { kind: 'first', done: 312, total: 5400, more: false }

test('where sync brings nothing, no update is said to come through it: this device installs it, whoever is asked', () => {
	const none: SyncStand[] = [
		{ kind: 'not-joined', note: null },
		{ kind: 'not-started', problem: 'no database' },
		// (Until the person says whose the folder is, and they may leave it at that.)
		{ kind: 'whose', link: { is: 'dead' }, you: 'Arthur' },
		{ kind: 'installing', by: 'app', givenUp: true, you: 'Arthur' },
		{ kind: 'off', code: 'revoked' },
		{ kind: 'off', code: 'outdated-client' },
		{ kind: 'off', code: 'unauthorized' }
	]
	for (const stand of none) {
		for (const admin of [true, false, null]) expect(installsByItself(stand, admin)).toBe(true)
		expect(comingText(stand, member)).toBe(`This device installs it by itself within 6 hours, while Obsidian is open. ${NOW}`)
		expect(comingText(stand, { ...member, auto: false })).toBe(`Automatic updates are off. ${NOW}`)
	}
})

test("where sync runs, only an admin's device installs it by itself; anyone else's says what the update waits for, and that it needn't", () => {
	const waits: [SyncStand, string][] = [
		[FIRST, ', and sync is still bringing the vault to this device for the first time (312 of 5,400 files).'],
		[{ kind: 'unreachable', problem: "Couldn't reach the server." }, ', but your server gives no answer now.'],
		[{ kind: 'waits', problem: 'Failed to fetch' }, ', but your server gives no answer now.'],
		[{ kind: 'starting' }, ', and sync is still starting on this device.'],
		[{ kind: 'installing', by: 'app', givenUp: false, you: 'Arthur' }, ', and sync starts here once this vault is installed.'],
		...(['on', 'asks', 'incomplete'] as const).map((kind): [SyncStand, string] => [{ kind }, '.'])
	]
	for (const [stand, says] of waits) {
		expect(installsByItself(stand, true)).toBe(true)
		for (const admin of [false, null]) {
			expect(installsByItself(stand, admin)).toBe(false)
			// (Until an admin's device has it there is nothing sync could bring, however it stands.)
			expect(comingText(stand, { auto: true, admin })).toBe(`It comes through sync once a device of one of your vault's admins has installed it${says} ${NOW}`)
		}
	}
})

test("an admin's device in its first sync says that it installs it only once that is through, never within some hours", () => {
	const admin = { auto: true, admin: true }
	expect(comingText(FIRST, admin)).toBe(`This device installs it by itself, but not before the whole vault is here (312 of 5,400 files). ${NOW}`)
	expect(comingText(FIRST, { ...admin, auto: false })).toBe(`Automatic updates are off. ${NOW}`)
	for (const kind of ['on', 'asks', 'incomplete'] as const) expect(comingText({ kind }, admin)).toBe(`This device installs it by itself within 6 hours, while Obsidian is open. ${NOW}`)
})
