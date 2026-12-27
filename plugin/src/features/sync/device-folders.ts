/*
	──────────────────────────────
	 Folders not kept on this device
	──────────────────────────────
	The pure part of the settings' list of what this device doesn't keep, or has on demand (`DeviceFolders.svelte`): a folder's place as
	a person types it, how much is in each folder, what can be chosen for it, and each choice in words. The engine does the
	work (`SyncEngine.setDeviceMode`), and a file's or folder's menu makes the same choices.

	→ KEY: what is typed is one place in the vault, and nothing else: `.cache` is the folder at its top, not every folder called that.
*/

import type { FileMeta } from '@oxidian/protocol'
import { classifyPath, foldPath, syncs } from '@oxidian/paths'
import { modeFor, within, type DeviceMode, type DeviceModeSetting } from '@oxidian/sync-client'
import { formatBytes, inheritedChoice } from './sharing/device-choice'
import { standText, type SyncStand } from './stand'

/** What was typed: a place in the vault, as the engine names it, or why it can't be chosen. */
export type TypedPlace = { place: string } | { problem: string }

/** The example of a place, in the field and in what is said of one that isn't. */
export const EXAMPLE = 'Projects/Site/.cache'

/**
 * @description Reads the place of a folder (or file) as typed. Slashes at its ends don't count, and a backslash is a slash.
 * @param configDir - the vault's settings folder: without its plugins a device has no Oxidian, so it can't be chosen
 * @returns null when nothing is typed
 * @example typedPlace(' Projects\\Site\\.cache\\ ', '.obsidian') // { place: 'Projects/Site/.cache' }
 */
export function typedPlace(text: string, configDir: string): TypedPlace | null {
	// (Obsidian names files so too. A page or a phone may put another kind of space in.)
	const typed = text.replace(/[\u00a0\u202f]/g, ' ').normalize('NFC').trim()
	if (!typed) return null
	if (typed.includes('*')) return { problem: `A * can't stand for part of a name here. Type the whole place of one folder, such as ${EXAMPLE}.` }
	if (/^([a-z]+:([\\/]|$)|[\\/]{2}|~[\\/])/i.test(typed)) return { problem: `This is a place on your computer. Type where the folder is inside this vault, such as ${EXAMPLE}.` }

	const parts = typed
		.split(/[\\/]/)
		// (A phone's keyboard puts a space after a word it completes. No name ends in one: Windows can't have it.)
		.map((part) => part.trimEnd())
		.filter((part) => part !== '' && part !== '.')
	if (parts.includes('..')) return { problem: `A place can't have .. in it. Type where the folder is, from the top of the vault, such as ${EXAMPLE}.` }
	if (!parts.length) return { problem: 'This is the whole vault. Type the place of a folder in it.' }

	const place = parts.join('/')
	if (within(place, '.oxidian')) return { problem: '.oxidian holds what Oxidian needs on this device alone. It never syncs, so there is nothing to choose.' }
	if (within(place, configDir) || within(configDir, place)) return { problem: `${configDir} holds Obsidian's settings and plugins, so every device keeps it.` }
	// (Asked about a file in it: a folder that never syncs is known by what is inside.)
	if (!syncs(classifyPath(`${place}/file`, { configDir }))) return { problem: `${place} never syncs, so there is nothing to choose.` }
	return { place }
}

/** Whether a place is in a hidden folder, or is one: Obsidian's file list doesn't show it, so none of its files is ever opened there. */
export const isHidden = (place: string): boolean => place.split('/').some((part) => part.startsWith('.'))

/** What the vault has in a folder, all folders in it included. A file is counted as itself. */
export interface Inside {
	/** The folder's place, as the vault spells it. */
	path: string
	/** Notes. Their size isn't known: the server's list has none. */
	notes: number
	/** The other files, and what they take together. */
	files: number
	bytes: number
	/** A hidden folder or file is somewhere in it. */
	hidden: boolean
	/** It's a file itself. */
	isFile: boolean
}

/** What is in each folder of the vault, by its place as `foldPath` has it. */
export type Sizes = ReadonlyMap<string, Inside>

/**
 * @description Counts every folder of the vault in one go, so that each question after it is a look into a map, however many are asked.
 * @param list - the server's list of files, as this person may see it
 */
export function sizesOf(list: readonly Pick<FileMeta, 'path' | 'kind' | 'size' | 'deleted'>[]): Sizes {
	const sizes = new Map<string, Inside>()
	for (const { path, kind, size, deleted } of list) {
		if (deleted) continue
		const folded = foldPath(path)
		for (let end = folded.indexOf('/'), depth = 1; ; end = folded.indexOf('/', end + 1), depth++) {
			const key = end < 0 ? folded : folded.slice(0, end)
			let inside = sizes.get(key)
			if (!inside) sizes.set(key, (inside = { path: end < 0 ? path : path.split('/').slice(0, depth).join('/'), notes: 0, files: 0, bytes: 0, hidden: false, isFile: end < 0 }))
			if (kind === 'note') inside.notes++
			else {
				inside.files++
				inside.bytes += size
			}
			if (end < 0) break
			inside.hidden ||= folded.includes('/.', end)
		}
	}
	return sizes
}

/**
 * @description A place as the vault spells it, as far down as that is known: by the server's list, or by a choice for a folder around it. Of the
 *   two ways to store an accent, only the one that the files have is their folder to the engine.
 */
export function spelledAs(place: string, choices: readonly DeviceModeSetting[], sizes: Sizes | null): string {
	const parts = place.split('/')
	for (let depth = parts.length; depth; depth--) {
		const folded = foldPath(parts.slice(0, depth).join('/'))
		const path = sizes?.get(folded)?.path ?? choices.find((choice) => foldPath(choice.path) === folded)?.path
		if (path !== undefined) return [path, ...parts.slice(depth)].join('/')
	}
	return place
}

/** How many of `paths` are in each of `places`, by the place as given, with one look at each path. */
export function countIn(places: readonly string[], paths: readonly string[]): Map<string, number> {
	const counts = new Map(places.map((place) => [place.toLowerCase(), 0]))
	if (counts.size)
		for (const path of paths) {
			const folded = path.toLowerCase()
			for (let end = folded.indexOf('/'); ; end = folded.indexOf('/', end + 1)) {
				const key = end < 0 ? folded : folded.slice(0, end)
				const count = counts.get(key)
				if (count !== undefined) counts.set(key, count + 1)
				if (end < 0) break
			}
		}
	return new Map(places.map((place) => [place, counts.get(place.toLowerCase())!]))
}

/** What is in a folder, in words: "40 notes and 12 other files (3.4 MB)". */
export function insideText({ notes, files, bytes }: Inside): string {
	const size = files ? ` (${formatBytes(bytes)})` : ''
	if (!files) return count(notes, 'note')
	return (notes ? `${count(notes, 'note')} and ${count(files, 'other file')}` : count(files, 'file')) + size
}

/** Whether a choice says what holds without it too (the folder around it was chosen the same way since). */
export const saysNothing = ({ path, mode }: DeviceModeSetting, choices: readonly DeviceModeSetting[]): boolean => inheritedChoice(path, choices).mode === mode

/** What each choice is called on its button. */
export const BUTTONS: Readonly<Record<DeviceMode, string>> = { keep: 'Keep here', demand: 'On demand', skip: "Don't keep here" }

/**
 * @description What can be chosen for a place: all but what it is already.
 * → KEY: a hidden folder isn't offered on demand. It's mostly programs that work there, and to them a file that isn't downloaded is an
 *   empty one: what they write into it can be lost.
 */
export function choicesFor(place: string, choices: readonly DeviceModeSetting[]): DeviceMode[] {
	const now = modeFor(place, choices)
	return (['skip', 'demand', 'keep'] as const).filter((mode) => mode !== now && !(mode === 'demand' && isHidden(place)))
}

/**
 * @description Why there is no list now, and nothing can be chosen: sync hasn't loaded on this device, or doesn't run there.
 * @param stand - where sync stands. (Of one that was stopped it says no more than of one that hasn't begun.)
 * @param isStarting - it's loading
 */
export function awaitedText(stand: SyncStand, isStarting: boolean): string {
	if (isStarting) return 'Sync is still loading on this device. The list comes once it has.'
	return `${stand.kind === 'starting' ? "Sync isn't running on this device now." : standText(stand)} The list comes once sync runs.`
}

/** What each choice does, for somebody who hasn't made it before. */
const KEEP = 'Keep here brings its files to this device.'
const ON_DEMAND = 'On demand keeps their names here, and each file downloads when you open it.'
/** What other programs on this device meet in a hidden folder that isn't kept there. */
const HIDDEN_WARNING =
	"Obsidian doesn't show this folder, but other programs may work in it. They won't find its files on this device any more, and a file that one of them writes anew becomes a second copy for everyone who has the folder."
/** Why such a folder isn't offered on demand, and the same for one that is all the same, as the folder around it. */
const NO_DEMAND = "On demand can't be chosen here: programs would find the files empty, and what they write into them could be lost."
const HIDDEN_ON_DEMAND = "programs find its files empty until they're downloaded, and what they write into them can be lost"
/** The same for a folder that Obsidian shows. */
const WARNING = "Other programs on this device won't find the files that aren't kept here, and find those on demand empty until they're downloaded. What a program writes into an empty one can be lost."

/** What is known of the vault as something is said of a place. */
export interface Known {
	/** What is in each folder by the server's list. Null: not known (yet). */
	sizes: Sizes | null
	/** How many files of the place are on this device, as far as sync knows. */
	here: number
	/** How many more of them are on demand here and not downloaded. */
	waiting: number
	/** Whether that is all of them: until sync has gone through the files on this device, there may be more (`SyncEngine.onDevice`). */
	isCounted: boolean
	connected: boolean
}

/** What there is to say of a place as typed, before anything is chosen for it. */
export function placeText(place: string, choices: readonly DeviceModeSetting[], { sizes, here, waiting, isCounted, connected }: Known): string {
	const inside = sizes?.get(foldPath(place))
	const said: string[] = []
	if (inside) said.push(inside.isFile ? `${place} is ${insideText(inside)}.` : `In ${place}: ${insideText(inside)}.`)
	else if (here || waiting) {
		const known: string[] = []
		if (here) known.push(`${count(here, 'file')} on this device`)
		if (waiting) known.push(`${count(waiting, 'file')} that ${waiting === 1 ? "isn't" : "aren't"} downloaded`)
		said.push(`In ${place}: ${isCounted ? '' : 'at least '}${known.join(' and ')}.`)
	}
	else if (!isCounted) said.push(`Sync knows of no file in ${place} so far, but it hasn't gone through all files on this device yet.${sizes || connected ? '' : ' Check the name.'}`)
	else if (sizes) said.push(`No synced file is in ${place} so far. What you choose counts for whatever comes there.`)
	else if (!connected) said.push(`This device has no synced file in ${place}. Whether your other devices have it can't be told without a connection, so check the name.`)

	const around = inheritedChoice(place, choices)
	const isEmptied = around.mode === 'demand' && isHidden(place)
	if (around.mode !== 'keep') said.push(`${around.mode === 'skip' ? "It isn't on this device now" : 'It is on demand now'}, as you chose for ${around.from}${isEmptied ? `: ${HIDDEN_ON_DEMAND}` : ''}.`)

	const offered = choicesFor(place, choices)
	if (offered.includes('keep')) said.push(KEEP)
	if (offered.includes('demand')) said.push(ON_DEMAND)
	if (!isHidden(place)) said.push(inside?.hidden ? `${WARNING} That goes for the hidden folders in it too.` : WARNING)
	else if (offered.includes('skip')) said.push(isEmptied ? HIDDEN_WARNING : `${HIDDEN_WARNING} ${NO_DEMAND}`)
	return said.join(' ')
}

/** What is known of a choice's files on this device. */
export interface FilesHere {
	/** How many of those on demand aren't downloaded. */
	waiting: number
	/** How many are still here though they aren't to be kept. */
	left: number
	/** Whether that is all of them (see `Known`). */
	isCounted: boolean
}

/** What a choice in the list does. */
export function choiceMeaning(choice: DeviceModeSetting, choices: readonly DeviceModeSetting[]): string {
	const { path, mode } = choice
	const around = inheritedChoice(path, choices)
	if (saysNothing(choice, choices)) return `${NOW[mode]}, as ${around.from ? `${around.from} is` : 'it would be anyway'}. This choice changes nothing now.`
	if (mode === 'keep') return `${NOW.keep}, though ${around.from} ${around.mode === 'skip' ? "isn't" : 'is on demand'}.`
	if (mode === 'skip') return `${NOW.skip}.`
	return isHidden(path)
		? "On demand. Obsidian doesn't show this folder, so its files only come with Download now. Until then programs find them empty, and what they write into them can be lost."
		: 'On demand: files download when you open them.'
}

/**
 * @description How much a choice in the list is about: a line of its own, as it's known later than the rest. Empty while there's nothing to say.
 * @param sizes - null: not known (yet)
 */
export function choiceFiles({ path, mode }: DeviceModeSetting, sizes: Sizes | null, { waiting, left, isCounted }: FilesHere): string {
	const inside = sizes?.get(foldPath(path))
	const said: string[] = []
	if (inside) said.push(inside.isFile ? `It's ${insideText(inside)}.` : `In it: ${insideText(inside)}.`)
	else if (sizes && !left && isCounted) said.push('No synced file is in it so far.')
	// (An open one goes once it's closed. What was put there after the choice stays, and goes to the others too.)
	if (mode === 'skip' && left) said.push(`${isCounted ? '' : 'At least '}${count(left, 'file')} ${left === 1 ? 'is' : 'are'} still here: open now, not sent yet, or made here since.`)
	if (mode === 'demand' && waiting) said.push(`${count(waiting, 'file')} ${waiting === 1 ? "isn't" : "aren't"} downloaded.`)
	return said.join(' ')
}

/** What was chosen for a place, to start a sentence with. (Not what is there: a file may still be on its way here, or not gone yet.) */
const NOW: Readonly<Record<DeviceMode, string>> = { keep: 'Kept on this device', demand: 'On demand', skip: 'Not kept on this device' }

/**
 * @description What is said once a choice is made: for those who don't see the list change.
 * @param known - what was known of the place as it was chosen
 */
export function chosenText(place: string, mode: DeviceMode, { sizes, here, waiting, isCounted, connected }: Known): string {
	const chosen = `${place}: ${{ keep: 'kept on this device', demand: 'on demand on this device', skip: 'not kept on this device' }[mode]}.`
	if (mode === 'keep') return connected ? chosen : `${chosen} What isn't here yet comes once sync is connected.`
	return here || waiting || !isCounted || sizes?.has(foldPath(place)) ? chosen : `${chosen} It had no synced file here.`
}

/** The same after "Download now". `left`: how many of its files still aren't downloaded. */
export const downloadedText = (place: string, left: number): string => (left ? `${place}: ${count(left, 'file')} still ${left === 1 ? "isn't" : "aren't"} downloaded.` : `${place}: everything is downloaded.`)

const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`
