import { expect, test } from 'bun:test'
import { type HomeVault, homeCard, menuDot, menuOffersInstall, menuOffersOpen } from './vault-menu'

const fresh: HomeVault = { paired: true, installed: false, offerable: true, underway: false, dismissed: false, dotSeen: false }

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
