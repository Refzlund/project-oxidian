import { expect, test } from 'bun:test'
import type { UpdateInfo } from '../native/contract'
import { menuDot, menuLabel } from '../menu/menu-dot'
import { CHECK_EVERY_MS, checkDue, dotKey, playProgressEnds, promptAllowed, promptDue, updateDot, updateKey, updateRowText, updateTitle } from './update-flow'

const base: UpdateInfo = { enabled: true, source: 'github', current: '0.2.2', latest: null, checkedAt: 1, error: null, canInstall: true, downloading: false, ready: false }
const newer: UpdateInfo = { ...base, latest: { version: '0.3.0', notes: '', page: '', size: 1 } }
const play: UpdateInfo = { ...base, source: 'play', latest: { version: null, versionCode: 30, notes: '', page: '', size: 0 } }

test('opening the app checks at most every 20 minutes, and never with the setting off', () => {
	expect(checkDue(true, null, 1_000)).toBe(true)
	expect(checkDue(true, 1_000, 1_000 + CHECK_EVERY_MS - 1)).toBe(false)
	expect(checkDue(true, 1_000, 1_000 + CHECK_EVERY_MS)).toBe(true)
	expect(checkDue(true, 5_000, 1_000)).toBe(true)
	expect(checkDue(false, null, 1_000)).toBe(false)
	expect(CHECK_EVERY_MS).toBe(20 * 60_000)
})

test('the offer is shown once per version per app start, and only with "Ask to update immediately" on', () => {
	expect(promptDue(newer, true, new Set())).toBe(true)
	expect(promptDue(newer, false, new Set())).toBe(false)
	expect(promptDue(newer, true, new Set(['0.3.0']))).toBe(false)
	// Another version since: offered again.
	expect(promptDue({ ...newer, latest: { ...newer.latest!, version: '0.3.1' } }, true, new Set(['0.3.0']))).toBe(true)
	expect(promptDue(base, true, new Set())).toBe(false)
	// Already downloading, or downloaded: the row says so; no prompt.
	expect(promptDue({ ...play, downloading: true }, true, new Set())).toBe(false)
	expect(promptDue(play, true, new Set())).toBe(true)
})

test('the words name both versions, or say "the latest version" when Play gives only a code', () => {
	expect(updateTitle(newer)).toBe('Update Oxidian from 0.2.2 to 0.3.0')
	expect(updateTitle(play)).toBe('Update Oxidian to the latest version')
	expect(updateTitle(base)).toBeNull()
	expect(updateKey(play)).toBe('code:30')
	expect(updateRowText(newer, null)).toBe('Update Oxidian from 0.2.2 to 0.3.0')
	expect(updateRowText(newer, { received: 50, total: 100 })).toBe('Downloading… 50%')
	expect(updateRowText({ ...play, downloading: true }, null)).toBe('Downloading the update…')
	expect(updateRowText({ ...play, ready: true }, null)).toBe('Restart to update')
	expect(updateRowText(base, null)).toBeNull()
})

test('the dot shows for an update until the menu is opened, and once more when Play has it ready', () => {
	expect(updateDot(newer, null)).toBe(true)
	expect(updateDot(newer, dotKey(newer))).toBe(false)
	expect(updateDot(base, null)).toBe(false)
	const ready = { ...play, ready: true }
	expect(updateDot(ready, dotKey(play))).toBe(true)
	expect(updateDot(ready, dotKey(ready))).toBe(false)
})

test('one dot, fed by every reason, named in the button’s label', () => {
	const update = { show: true, label: 'update available' }
	const vault = { show: false, label: 'vault not installed' }
	expect(menuDot([update, vault])).toBe(true)
	expect(menuDot([{ ...update, show: false }, vault])).toBe(false)
	expect(menuLabel([update, vault])).toBe('Menu, update available')
	expect(menuLabel([update, { ...vault, show: true }])).toBe('Menu, update available, vault not installed')
	expect(menuLabel([])).toBe('Menu')
})

test('the offer never lands on the vault install, joining or pairing, nor while a vault install is under way', () => {
	expect(promptAllowed('/', 'idle')).toBe(true)
	expect(promptAllowed('/', 'done')).toBe(true)
	expect(promptAllowed('/', null)).toBe(true)
	expect(promptAllowed('/vault/install', 'idle')).toBe(false)
	expect(promptAllowed('/vault/install/keep', 'confirm')).toBe(false)
	expect(promptAllowed('/join', null)).toBe(false)
	expect(promptAllowed('/pair', null)).toBe(false)
	for (const phase of ['confirm', 'waiting', 'running']) expect(promptAllowed('/', phase)).toBe(false)
})

test('Play’s download ends when all of it came, or when it failed or was cancelled (0, 0)', () => {
	expect(playProgressEnds({ received: 100, total: 100 })).toBe(true)
	expect(playProgressEnds({ received: 0, total: 0 })).toBe(true)
	expect(playProgressEnds({ received: 40, total: 100 })).toBe(false)
	expect(playProgressEnds({ received: 5, total: 0 })).toBe(false)
})
