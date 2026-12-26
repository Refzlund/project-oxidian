import { expect, test } from 'bun:test'
import { canInstall, type HomeVault, homeCard, menuDot, menuOffersInstall, menuOffersOpen } from './vault-menu'

const fresh: HomeVault = { paired: true, installed: false, gone: false, offerable: true, underway: false, dismissed: false, dotSeen: false }

test('the start screen offers the install until it is dismissed, then the menu does, with a dot until opened', () => {
	expect(homeCard(fresh)).toBe('offer')
	expect(menuOffersInstall(fresh)).toBe(false)
	expect(menuDot(fresh)).toBe(false)

	const dismissed = { ...fresh, dismissed: true }
	expect(homeCard(dismissed)).toBeNull()
	expect(menuOffersInstall(dismissed)).toBe(true)
	expect(menuDot(dismissed)).toBe(true)

	// Seen once is enough: the dot goes, the row stays.
	const seen = { ...dismissed, dotSeen: true }
	expect(menuDot(seen)).toBe(false)
	expect(menuOffersInstall(seen)).toBe(true)
})

test('an install going on keeps its card on the start screen, dismissed or not', () => {
	expect(homeCard({ ...fresh, underway: true })).toBe('installing')
	expect(homeCard({ ...fresh, underway: true, dismissed: true })).toBe('installing')
})

test('installed: Open Obsidian is in the menu only, and nothing of the vault is on the start screen', () => {
	const installed = { ...fresh, installed: true, dismissed: true }
	expect(homeCard(installed)).toBeNull()
	expect(homeCard({ ...installed, underway: true })).toBeNull()
	expect(menuOffersOpen(installed)).toBe(true)
	expect(menuOffersInstall(installed)).toBe(false)
	expect(menuDot(installed)).toBe(false)
	expect(menuOffersOpen(fresh)).toBe(false)
})

test('a vault whose folder was deleted is offered again on the start screen, dismissed before or not, and isn’t opened', () => {
	const gone = { ...fresh, gone: true, dismissed: true }
	expect(homeCard(gone)).toBe('offer')
	expect(menuOffersOpen(gone)).toBe(false)
	// Once is enough: the card is there, so the menu has no row and no dot for it.
	expect(menuOffersInstall(gone)).toBe(false)
	expect(menuDot(gone)).toBe(false)
	expect(homeCard({ ...gone, underway: true })).toBe('installing')
	expect(homeCard({ ...gone, offerable: false })).toBeNull()
})

test('a vault read from a folder isn’t installed again, unless that folder is gone', () => {
	const link = { state: 'linked' as const, folder: 'Family', location: 'Documents/Family' }
	expect(canInstall(null, null)).toBe(true)
	expect(canInstall({ state: 'none', link, gone: null }, null)).toBe(false)
	expect(canInstall({ state: 'none', link: { ...link, state: 'lost' }, gone: 'Documents/Family' }, null)).toBe(true)
	// A server too old to make codes: only a join link's own code installs.
	expect(canInstall({ state: 'none', link: null, gone: null }, false)).toBe(false)
	expect(canInstall({ state: 'ready', link: null, gone: null }, false)).toBe(true)
})

test('nothing is offered unpaired, or where the vault can’t be installed from the phone', () => {
	const unpaired = { ...fresh, paired: false, dismissed: true }
	expect(homeCard(unpaired)).toBeNull()
	expect(menuOffersInstall(unpaired)).toBe(false)
	expect(menuDot(unpaired)).toBe(false)
	const cannot = { ...fresh, offerable: false, dismissed: true }
	expect(homeCard({ ...cannot, dismissed: false })).toBeNull()
	expect(menuOffersInstall(cannot)).toBe(false)
	expect(menuDot(cannot)).toBe(false)
})
