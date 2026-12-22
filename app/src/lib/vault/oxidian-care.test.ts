import { expect, test } from 'bun:test'
import type { OxidianCare } from '../native/contract'
import { careCard, repairNotice } from './oxidian-care'

const quiet: OxidianCare = { card: null, location: null, needsFolder: false, offer: false, tooOld: null, byItself: true }

test('nothing is shown while Oxidian is fine, for the offer alone, or from an app that doesn’t say', () => {
	expect(careCard(quiet)).toBeNull()
	expect(careCard({ ...quiet, offer: true })).toBeNull()
	expect(careCard(undefined)).toBeNull()
})

test('a repaired Oxidian says to restart Obsidian, with nothing to repair', () => {
	expect(careCard({ ...quiet, card: 'repaired', location: 'Vault' })).toEqual({
		kind: 'repaired',
		title: 'Oxidian was repaired in your vault',
		text: 'Restart Obsidian to use it.',
		repair: false
	})
})

test('a missing Oxidian offers Repair, and says when the folder is asked for first', () => {
	const ready = careCard({ ...quiet, card: 'missing', location: 'Documents/Family' })
	expect(ready).toMatchObject({ kind: 'missing', title: 'Oxidian is missing from your vault', repair: true })
	expect(ready?.text).toContain('in Documents/Family')
	expect(ready?.text).not.toContain('Use this folder')
	expect(careCard({ ...quiet, card: 'missing', location: 'Vault', needsFolder: true })?.text).toContain('Use this folder')
	expect(careCard({ ...quiet, card: 'missing' })?.text).toStartWith('Its files are gone')
})

test('a release too old to put back is named, with what happens next', () => {
	const waiting: OxidianCare = { ...quiet, card: 'missing', location: 'Vault', tooOld: '0.7.0' }
	expect(careCard(waiting)?.text).toContain('(0.7.0)')
	expect(careCard(waiting)?.text).toContain('by itself once a newer one is out')
	expect(careCard({ ...waiting, byItself: false })?.text).toContain('Tap Repair again')
	expect(careCard({ ...waiting, tooOld: null })?.text).not.toContain('newer one')
	expect(repairNotice('waiting')).toContain('no newer Oxidian')
})

test('a repair says only what the card doesn’t', () => {
	expect(repairNotice('repaired')).toBeNull()
	expect(repairNotice('cancelled')).toBeNull()
	expect(repairNotice('fine')).toContain('fine')
	expect(repairNotice('switch-on')).toContain('Community plugins')
})
