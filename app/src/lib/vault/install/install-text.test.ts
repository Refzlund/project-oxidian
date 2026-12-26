import { expect, test } from 'bun:test'
import { confirmButtons, confirmSentence, guideSteps, leftNotes, megabytes, phaseTitle, STEP_LABELS, STEP_ORDER, typedPath, waitingLine } from './install-text'

test('the confirm sentence is the owner’s, with the size once it is known', () => {
	expect(confirmSentence(null, false)).toBe('This will install the latest version of Obsidian, the plugins in your vault, and sync your files')
	expect(confirmSentence(340_000_000, false)).toBe('This will install the latest version of Obsidian, the plugins in your vault, and sync your files (about 340 MB)')
	expect(confirmSentence(4_520_000, false)).toEndWith('(about 4.5 MB)')
	expect(confirmSentence(12_000, false)).toEndWith('(about 0.1 MB)')
	expect(confirmSentence(1_234_000_000, false)).toEndWith('(about 1,234 MB)')
	expect(confirmSentence(340_000_000, true)).not.toContain('MB')
})

test('megabytes are decimal, whole from 10 MB', () => {
	expect(megabytes(9_960_000)).toBe('10 MB')
	expect(megabytes(9_940_000)).toBe('9.9 MB')
	expect(megabytes(0)).toBe('0.1 MB')
})

test('a metered network offers Wi-Fi first and mobile data; an unmetered one, one Install', () => {
	expect(confirmButtons({ choices: ['wifi'] })).toEqual([{ label: 'Install', mobileData: false, main: true }])
	expect(confirmButtons({ choices: ['wifi', 'mobile'] })).toEqual([
		{ label: 'Install on Wi-Fi', mobileData: false, main: true },
		{ label: 'Use mobile data', mobileData: true, main: false }
	])
})

test('a download within the mobile-data limits makes mobile data the default, Wi-Fi still offered', () => {
	expect(confirmButtons({ choices: ['mobile', 'wifi'] })).toEqual([
		{ label: 'Use mobile data', mobileData: true, main: true },
		{ label: 'Install on Wi-Fi', mobileData: false, main: false }
	])
})

test('the checklist has the owner’s four lines, in order', () => {
	expect(STEP_ORDER.map((key) => STEP_LABELS[key])).toEqual(['Latest version of Obsidian for Android', 'Creating folder', 'Syncing files', 'Linking Oxidian to your vault'])
})

test('titles and the waiting line follow the phase', () => {
	expect(phaseTitle({ phase: 'confirm' })).toBe('Install your vault')
	expect(phaseTitle({ phase: 'running' })).toBe('Installing your vault')
	expect(phaseTitle({ phase: 'done' })).toBe('Vault installed on this phone')
	expect(waitingLine({ phase: 'waiting', network: 'wifi' })).toStartWith('Waiting for Wi-Fi.')
	expect(waitingLine({ phase: 'waiting', network: 'mobile' })).toStartWith('Waiting for a connection.')
	expect(waitingLine({ phase: 'running', network: 'wifi' })).toBeNull()
})

test('the done screen says what Oxidian still brings', () => {
	expect(leftNotes({ olderServer: false, oldPlugin: false, notesOnly: false, leftToPlugin: 0 })).toEqual([])
	expect(leftNotes({ olderServer: false, oldPlugin: true, notesOnly: false, leftToPlugin: 2 })).toEqual(['Oxidian downloads your files the first time Obsidian opens the vault.'])
	expect(leftNotes({ olderServer: false, oldPlugin: false, notesOnly: false, leftToPlugin: 1 })).toEqual(['Oxidian brings 1 file itself once Obsidian opens the vault.'])
	expect(leftNotes({ olderServer: false, oldPlugin: false, notesOnly: true, leftToPlugin: 1200 })[1]).toBe('Oxidian brings 1,200 files itself once Obsidian opens the vault.')
	expect(leftNotes({ olderServer: true, oldPlugin: false, notesOnly: false, leftToPlugin: 3 })).toEqual(['Oxidian downloads your files the first time Obsidian opens the vault.'])
})

test('the guide names the vault’s own folder', () => {
	const steps = guideSteps('Documents/Family')
	expect(steps).toHaveLength(4)
	expect(steps[2]).toBe('Pick Documents/Family.')
	expect(steps[0]).toContain('Use my existing vault')
	// An old vault, opened first, has another way there: Obsidian's vault list, whose button this is.
	expect(steps[0]).toContain('“Manage vaults”, then “Open folder as vault”')
	expect(steps[3]).toContain('Trust author and enable plugins')
})

test('the vault folder’s path follows its name as it is typed', () => {
	expect(typedPath('Documents', 'Family')).toBe('Documents/Family')
	expect(typedPath('Documents', '  My vault ')).toBe('Documents/My vault')
	expect(typedPath('Documents', '')).toBe('Documents')
	expect(typedPath(null, 'Family')).toBe('Family')
})
