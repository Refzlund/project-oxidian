import { expect, test } from 'bun:test'
import { conflictCopyPath } from './outside'
import { partOfPage, partPath } from '../core/companion-parts'
import {
	annotatedPdfs,
	annotationMarksCss,
	companionNamePatterns,
	createNavigatorHider,
	navigatorShape,
	persistableWithout,
	withCompanionPatterns,
	withoutCompanionPatterns,
	type NavigatorProfile
} from './navigator'

/*
	A PDF and its notes as one row in Notebook Navigator: the notes hidden through its own "Hide files" list (in
	memory only, never saved), the PDF marked. Moving the pair is `pair.ts`'s (`pair.test.ts`).
*/

/**
 * Notebook Navigator 3.6.1's "Hide files" glob, as its main.js matches a file's name (`wD`): `*` parts in order,
 * anchored at the start and end unless the glob starts or ends with `*`, case and Unicode form aside.
 */
function navigatorGlob(name: string, glob: string): boolean {
	const text = name.normalize('NFC').toLowerCase()
	const pattern = glob.normalize('NFC').toLowerCase()
	const parts = pattern.split('*').filter((part) => part.length)
	if (!parts.length) return true
	let at = 0
	let first = 0
	if (!pattern.startsWith('*')) {
		if (!text.startsWith(parts[0])) return false
		at = parts[0].length
		first = 1
	}
	const last = pattern.endsWith('*') ? parts.length : parts.length - 1
	for (let i = first; i < last; i++) {
		const found = text.indexOf(parts[i], at)
		if (found < 0) return false
		at = found + parts[i].length
	}
	if (pattern.endsWith('*')) return true
	const end = parts[parts.length - 1]
	const found = text.lastIndexOf(end)
	return found >= at && found + end.length === text.length
}

const hiddenByName = (path: string) => companionNamePatterns.some((glob) => navigatorGlob(path.split('/').pop()!, glob))

test('the globs hide a PDF’s note and every part it can be split into, never a copy left to compare', () => {
	expect(hiddenByName('Papers/Paper.pdf.annotations.md')).toBe(true)
	expect(hiddenByName('Papers/Paper.PDF.annotations.md')).toBe(true)
	// Every part's name, as the store makes them, up to a 5000-page PDF.
	for (let page = 51; page <= 5000; page += 50) expect(hiddenByName(partPath('Papers/Paper.pdf', partOfPage(page)))).toBe(true)
	expect(hiddenByName(conflictCopyPath('Papers/Paper.pdf.annotations.md', '2026-12-12 1400'))).toBe(false)
	expect(hiddenByName(conflictCopyPath('Papers/Paper.pdf.annotations.md', '2026-12-12 1400 10'))).toBe(false)
	expect(hiddenByName('Papers/Paper.pdf')).toBe(false)
	expect(hiddenByName('Papers/Paper.md')).toBe(false)
	expect(hiddenByName('Papers/Reading notes.md')).toBe(false)
})

test('the globs are added once, after what the person has, and taken out without touching it', () => {
	expect(withCompanionPatterns(['Templates', '*.tmp'])).toEqual(['Templates', '*.tmp', ...companionNamePatterns])
	expect(withCompanionPatterns([...companionNamePatterns])).toBeNull()
	// Notebook Navigator compares lowercased: one the person typed in capitals counts.
	expect(withCompanionPatterns(['*.PDF.annotations.md'])).toEqual(['*.PDF.annotations.md', companionNamePatterns[1]])
	expect(withoutCompanionPatterns(['Templates', ...companionNamePatterns, '*.tmp'])).toEqual(['Templates', '*.tmp'])
})

test('what Notebook Navigator saves leaves out the globs each profile is to lose, and changes nothing live', () => {
	const ours: NavigatorProfile = { id: 'a', hiddenFileNames: ['Templates', ...companionNamePatterns] }
	const theirs: NavigatorProfile = { id: 'b', hiddenFileNames: [...companionNamePatterns] }
	const record = { vaultProfile: 'a', vaultProfiles: [ours, theirs] }
	const saved = persistableWithout(record, (profile) => (profile.id === 'a' ? companionNamePatterns : [companionNamePatterns[1]])) as typeof record
	expect(saved.vaultProfiles.map((profile) => profile.hiddenFileNames)).toEqual([['Templates'], [companionNamePatterns[0]]])
	expect(saved.vaultProfile).toBe('a')
	expect(ours.hiddenFileNames).toEqual(['Templates', ...companionNamePatterns])
	expect(persistableWithout(record, () => [])).toBe(record)
})

test('annotated PDFs are those a note or a part names, when the PDF is there', () => {
	expect(
		annotatedPdfs([
			'A/Paper.pdf',
			'A/Paper.pdf.annotations.md',
			'A/Split.pdf',
			'A/Split.pdf.annotations 51-100.md',
			'A/Plain.pdf',
			'A/Gone.pdf.annotations.md',
			'A/Copied.pdf',
			conflictCopyPath('A/Copied.pdf.annotations.md', '2026-12-12 1400')
		])
	).toEqual(['A/Paper.pdf', 'A/Split.pdf'])
})

test('the mark is one rule over the annotated PDFs’ rows, a quote in a name escaped; none without any', () => {
	expect(annotationMarksCss([])).toBe('')
	const css = annotationMarksCss(['A/Paper.pdf', 'A/Say "hi".pdf'])
	expect(css).toContain('.nn-file[data-path="A/Paper.pdf"] .nn-file-name-label::after')
	expect(css).not.toContain('"hi"')
	expect(css.match(/\{/g)).toHaveLength(1)
})

/**
 * A Notebook Navigator plugin object as 3.6.1's, keeping what it saved and its settings listeners. Its profiles'
 * ids are `p0`, `p1`, ….
 */
function fakeNavigator(profiles: string[][]) {
	const saved: unknown[] = []
	const listeners = new Map<string, () => void>()
	let updates = 0
	class Controller {
		/** As 3.6.1's: a shallow copy of the live settings. */
		getPersistableSettings(this: Controller) {
			return { ...nn.settings }
		}
	}
	const nn = {
		settings: { vaultProfile: 'p0', vaultProfiles: profiles.map((hiddenFileNames, i) => ({ id: `p${i}`, hiddenFileNames })) as NavigatorProfile[] },
		settingsController: new Controller(),
		onSettingsUpdate() {
			updates++
			for (const listener of listeners.values()) listener()
		},
		registerSettingsUpdateListener: (id: string, listener: () => void) => listeners.set(id, listener),
		unregisterSettingsUpdateListener: (id: string) => listeners.delete(id),
		/** What `saveSettings` writes to its data.json. */
		save: () => saved.push(JSON.parse(JSON.stringify(nn.settingsController.getPersistableSettings()))),
		/** "Edit profiles" (rename, reorder): every profile replaced by a copy carrying its live list. */
		editProfiles: () => {
			nn.settings.vaultProfiles = [...nn.settings.vaultProfiles].reverse().map((p) => ({ ...p, hiddenFileNames: [...p.hiddenFileNames] }))
		},
		/** "Add profile": a new id, its lists copied from the active profile's live ones; then saved, then listeners. */
		addProfile: (id: string) => {
			const active = nn.settings.vaultProfiles.find((p) => p.id === nn.settings.vaultProfile)!
			nn.settings.vaultProfiles.push({ id, hiddenFileNames: [...active.hiddenFileNames] })
			nn.save()
			nn.onSettingsUpdate()
		}
	}
	return { nn, saved, listeners, updates: () => updates }
}

/** A hider over `nn`, running what it puts off at once when `flush` is called. */
function hiderOver(nn: () => unknown, wanted = () => true) {
	const queued: (() => void)[] = []
	const hider = createNavigatorHider(nn, wanted, (run) => queued.push(run))
	return { hider, flush: () => queued.splice(0).forEach((run) => run()) }
}

test('joined, every profile hides the notes, Notebook Navigator re-reads once, and its data.json never holds the globs', () => {
	const { nn, saved, updates } = fakeNavigator([['Templates'], []])
	const { hider, flush } = hiderOver(() => nn)
	expect(hider.connect()).toBe('joined')
	expect(nn.settings.vaultProfiles.map((p) => p.hiddenFileNames)).toEqual([['Templates', ...companionNamePatterns], [...companionNamePatterns]])
	flush()
	expect(updates()).toBe(1)
	nn.save()
	expect(saved).toEqual([{ vaultProfile: 'p0', vaultProfiles: [{ id: 'p0', hiddenFileNames: ['Templates'] }, { id: 'p1', hiddenFileNames: [] }] }])
	// Connecting again changes nothing and asks for no re-read.
	expect(hider.connect()).toBe('joined')
	flush()
	expect(updates()).toBe(1)
})

test('settings Notebook Navigator reloads (sync, a reset) get the globs again; leaving takes them out and unwraps its save', () => {
	const { nn, saved, listeners } = fakeNavigator([['Templates']])
	const { hider, flush } = hiderOver(() => nn)
	hider.connect()
	flush()
	nn.settings = { vaultProfile: 'p0', vaultProfiles: [{ id: 'p0', hiddenFileNames: ['Templates'] }] }
	nn.onSettingsUpdate()
	expect(nn.settings.vaultProfiles[0].hiddenFileNames).toEqual(['Templates', ...companionNamePatterns])
	hider.leave()
	expect(nn.settings.vaultProfiles[0].hiddenFileNames).toEqual(['Templates'])
	expect(Object.prototype.hasOwnProperty.call(nn.settingsController, 'getPersistableSettings')).toBe(false)
	expect(listeners.size).toBe(0)
	nn.save()
	expect(saved).toEqual([{ vaultProfile: 'p0', vaultProfiles: [{ id: 'p0', hiddenFileNames: ['Templates'] }] }])
})

test('globs the person had before are theirs: kept live, saved, and left in when leaving', () => {
	const { nn, saved } = fakeNavigator([[...companionNamePatterns]])
	const { hider } = hiderOver(() => nn)
	hider.connect()
	nn.save()
	hider.leave()
	expect(nn.settings.vaultProfiles[0].hiddenFileNames).toEqual([...companionNamePatterns])
	expect(saved).toEqual([{ vaultProfile: 'p0', vaultProfiles: [{ id: 'p0', hiddenFileNames: [...companionNamePatterns] }] }])
})

test('turned off, or Notebook Navigator gone or reloaded, the hider leaves; a new one is joined afresh', () => {
	let wanted = true
	let current: ReturnType<typeof fakeNavigator>['nn'] | undefined = fakeNavigator([[]]).nn
	const first = current
	const { hider } = hiderOver(() => current, () => wanted)
	hider.connect()
	wanted = false
	expect(hider.connect()).toBe('off')
	expect(first.settings.vaultProfiles[0].hiddenFileNames).toEqual([])
	wanted = true
	hider.connect()
	current = fakeNavigator([['x']]).nn
	expect(hider.connect()).toBe('joined')
	expect(first.settings.vaultProfiles[0].hiddenFileNames).toEqual([])
	expect(current.settings.vaultProfiles[0].hiddenFileNames).toEqual(['x', ...companionNamePatterns])
	current = undefined
	expect(hider.connect()).toBe('absent')
})

test('a Notebook Navigator of another shape, or not loaded yet, is left alone', () => {
	expect(navigatorShape(undefined)).toBe('absent')
	expect(navigatorShape({ settings: undefined })).toBe('not-ready')
	const { nn } = fakeNavigator([[]])
	expect(navigatorShape({ ...nn, settingsController: {} })).toBe('different')
	expect(navigatorShape({ ...nn, settings: { vaultProfiles: [{ hiddenFiles: [] }] } })).toBe('different')
	const changed = { ...nn, onSettingsUpdate: undefined }
	const { hider } = hiderOver(() => changed)
	expect(hider.connect()).toBe('different')
	expect(nn.settings.vaultProfiles[0].hiddenFileNames).toEqual([])
})

/** Every glob of ours anywhere in what was saved. */
const ourGlobsIn = (saved: unknown[]) => JSON.stringify(saved).match(/\*\.pdf\.annotations[^"]*/g) ?? []

test('profiles Notebook Navigator replaces with copies (rename, reorder, add) are saved without the globs, and cleaned on leaving', () => {
	const { nn, saved } = fakeNavigator([['Templates'], []])
	const { hider, flush } = hiderOver(() => nn)
	hider.connect()
	flush()
	nn.editProfiles()
	nn.save()
	// Added while the active profile's live list holds the globs: saved before Oxidian's listener ran.
	nn.addProfile('p2')
	nn.editProfiles()
	nn.save()
	expect(saved).toHaveLength(3)
	expect(ourGlobsIn(saved)).toEqual([])
	expect(nn.settings.vaultProfiles.every((p) => companionNamePatterns.every((g) => p.hiddenFileNames.includes(g)))).toBe(true)
	hider.leave()
	expect(nn.settings.vaultProfiles.map((p) => [p.id, p.hiddenFileNames])).toEqual([
		['p2', ['Templates']],
		['p0', ['Templates']],
		['p1', []]
	])
	nn.save()
	expect(ourGlobsIn(saved)).toEqual([])
})

test('a Notebook Navigator that deep-copies what it saves still saves no globs', () => {
	const { nn, saved } = fakeNavigator([['Templates']])
	nn.settingsController.getPersistableSettings = () => structuredClone(nn.settings)
	const { hider } = hiderOver(() => nn)
	hider.connect()
	nn.save()
	expect(ourGlobsIn(saved)).toEqual([])
	hider.leave()
	expect(nn.settings.vaultProfiles[0].hiddenFileNames).toEqual(['Templates'])
})

test('the person’s own globs survive copies: a profile copied from one that had them keeps them; once left, the wrapper saves as is', () => {
	const { nn, saved } = fakeNavigator([[...companionNamePatterns, 'Templates'], []])
	const { hider } = hiderOver(() => nn)
	hider.connect()
	nn.editProfiles()
	nn.addProfile('p2')
	nn.save()
	const last = saved.at(-1) as { vaultProfiles: { id: string; hiddenFileNames: string[] }[] }
	expect(Object.fromEntries(last.vaultProfiles.map((p) => [p.id, p.hiddenFileNames]))).toEqual({
		p0: [...companionNamePatterns, 'Templates'],
		p1: [],
		p2: [...companionNamePatterns, 'Templates']
	})
	// Someone wrapped the save after Oxidian: its wrapper stays, but strips nothing any more.
	const ours = nn.settingsController.getPersistableSettings
	nn.settingsController.getPersistableSettings = function (this: typeof nn.settingsController) {
		return ours.call(this)
	}
	hider.leave()
	nn.settings.vaultProfiles.find((p) => p.id === 'p1')!.hiddenFileNames = [...companionNamePatterns]
	nn.save()
	expect((saved.at(-1) as typeof last).vaultProfiles.find((p) => p.id === 'p1')!.hiddenFileNames).toEqual([...companionNamePatterns])
})
