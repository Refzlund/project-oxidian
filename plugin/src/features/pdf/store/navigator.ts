import { debounce } from 'obsidian'
import type OxidianPlugin from '../../../main'
import { cssString } from '../../sync/sharing/guards'
import { pdfPathForCompanion } from '../core/companion'

/*
	──────────────────────────────
	   A PDF and its notes in Notebook Navigator
	──────────────────────────────
	In Notebook Navigator a PDF and its notes (`Paper.pdf.annotations.md` and its parts) show as one row: the
	notes are hidden, and the PDF's name carries a highlighter mark when it has them. Moving, renaming and
	deleting need nothing here: Notebook Navigator moves with `fileManager.renameFile` and deletes with
	`fileManager.trashFile`, so the vault's events reach `pair.ts` as they do from the file explorer.

	→ KEY: Notebook Navigator (3.6.1) has no API to hide a file, and its filters are module functions nothing can
	  wrap. What it does read is its own "Hide files" list (`hiddenFileNames`, `*` globs) of each profile. So while
	  this is on, the two globs below are put into that list IN MEMORY, and its settings controller's
	  `getPersistableSettings` is wrapped to leave them out of what it saves: its `data.json` never holds them, and
	  turning this off (or Oxidian unloading) takes them out again. "Show hidden items" shows the notes, as for
	  any file it hides.
	→ KEY: a profile is known by its `id`, never by its object: Notebook Navigator replaces profiles with copies
	  that carry the live list (renaming or reordering them in "Edit profiles"; "Add profile" copies the active
	  one's list), and it may save before its settings listeners run. So at every save, and when leaving, each
	  profile loses the globs that aren't its own. Its own are the ones it had when first seen: when joining, or,
	  for a profile made meanwhile, the ones some profile had as its own (the one it was copied from may be any).
	→ GOTCHA: names, not the `oxidian-pdf` property: the copies the store leaves to compare
	  (`… (conflict <time>).md`) carry the property too and must stay visible. A part's name ends in its last
	  page, always a multiple of 50 (`partOfPage`), so `*0.md` takes every part and no copy (they end in `).md`).
	→ GOTCHA: while on, the globs also show in Notebook Navigator's "Hide files" setting. Typed there by the person
	  meanwhile, they still aren't saved (they read as Oxidian's); typed before, they are the person's and stay.
	→ GOTCHA: by name, a note whose PDF was deleted (the person kept it when asked) is hidden too, as in the file
	  explorer; it carries no mark, having no PDF row.
	→ The mark keys on `data-path` (the row's `.nn-file`), which Notebook Navigator keeps across re-renders; the
	  name's own `::before` and `::after` already carry sync's cloud and Sharing's owner label, so it is the
	  label's `::after`.
*/

/** Notebook Navigator's "Hide files" globs for a PDF's notes: the main note, and its parts by page range. */
export const companionNamePatterns: readonly string[] = ['*.pdf.annotations.md', '*.pdf.annotations *0.md']

/** One Notebook Navigator profile (the part used here). */
export interface NavigatorProfile {
	/** Which profile it is: kept by the copies Notebook Navigator makes of it. */
	id?: unknown
	/** Its "Hide files" list: names, or `*` globs over names and paths. */
	hiddenFileNames: string[]
}

/** The parts of Notebook Navigator's plugin object this uses; anything else and nothing is touched. */
interface NavigatorPlugin {
	settings: { vaultProfiles: NavigatorProfile[] }
	settingsController: { getPersistableSettings(): Record<string, unknown> }
	onSettingsUpdate(): void
	registerSettingsUpdateListener(id: string, listener: () => void): void
	unregisterSettingsUpdateListener(id: string): void
}

/** The id Oxidian's listener has among Notebook Navigator's settings listeners. */
const listenerId = 'project-oxidian-pdf-pairs'

/** The id of the stylesheet that marks annotated PDFs. */
const marksId = 'oxidian-pdf-annotated-marks'

/** An entry as Notebook Navigator compares names: case and Unicode form aside. */
const normal = (entry: string) => entry.normalize('NFC').toLowerCase().trim()

/**
 * A "Hide files" list with the companion globs added, or null when it already has them all (nothing to add).
 * @param list - a profile's list as it is
 */
export function withCompanionPatterns(list: readonly string[]): string[] | null {
	const has = new Set(list.map(normal))
	const missing = companionNamePatterns.filter((pattern) => !has.has(normal(pattern)))
	return missing.length ? [...list, ...missing] : null
}

/**
 * A "Hide files" list without some of the companion globs, or the list itself when it holds none of them.
 * @param patterns - the globs to take out (default: both)
 */
export function withoutCompanionPatterns(list: readonly string[], patterns: readonly string[] = companionNamePatterns): readonly string[] {
	const out = new Set(patterns.map(normal))
	const kept = list.filter((entry) => !out.has(normal(entry)))
	return kept.length === list.length ? list : kept
}

/** The companion globs a list holds (in the globs' own spelling). */
export const companionPatternsIn = (list: readonly string[]): string[] => {
	const has = new Set(list.map(normal))
	return companionNamePatterns.filter((pattern) => has.has(normal(pattern)))
}

/**
 * Notebook Navigator's settings as it would save them, each profile without the companion globs that aren't its own
 * (profiles that change are copied, never changed).
 * @param record - what `getPersistableSettings` returned
 * @param notOwn - the globs a profile is to lose
 */
export function persistableWithout(record: Record<string, unknown>, notOwn: (profile: NavigatorProfile) => readonly string[]): Record<string, unknown> {
	const profiles = record.vaultProfiles
	if (!Array.isArray(profiles)) return record
	let changed = false
	const saved = profiles.map((profile: NavigatorProfile) => {
		if (!Array.isArray(profile?.hiddenFileNames)) return profile
		const list = withoutCompanionPatterns(profile.hiddenFileNames, notOwn(profile))
		if (list === profile.hiddenFileNames) return profile
		changed = true
		return { ...profile, hiddenFileNames: [...list] }
	})
	return changed ? { ...record, vaultProfiles: saved } : record
}

/**
 * The PDFs that have notes: each PDF a companion note or part names, when that PDF exists.
 * @param paths - every file in the vault
 */
export function annotatedPdfs(paths: Iterable<string>): string[] {
	const all = new Set(paths)
	const found = new Set<string>()
	for (const path of all) {
		const pdf = pdfPathForCompanion(path)
		if (pdf && all.has(pdf)) found.add(pdf)
	}
	return [...found].sort()
}

/** Lucide's "highlighter", as a mask: the mark after an annotated PDF's name. */
const HIGHLIGHTER =
	"url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m9 11-6 6v3h9l3-3'/%3E%3Cpath d='m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4'/%3E%3C/svg%3E\")"

/**
 * The stylesheet marking annotated PDFs in Notebook Navigator's file list: a highlighter after the name. Empty when
 * there are none. Paths go through the Sharing marks' escape (a quote in a name must not end the string).
 */
export function annotationMarksCss(pdfPaths: readonly string[]): string {
	if (!pdfPaths.length) return ''
	const selectors = pdfPaths.map((path) => `.nn-file[data-path="${cssString(path)}"] .nn-file-name-label::after`)
	return `${selectors.join(',\n')} { content: ''; display: inline-block; width: 0.85em; height: 0.85em; margin-inline-start: 0.35em; vertical-align: -0.1em; background-color: var(--text-muted); -webkit-mask: ${HIGHLIGHTER} no-repeat center / contain; mask: ${HIGHLIGHTER} no-repeat center / contain; }`
}

/**
 * What a Notebook Navigator plugin object is to this: one to join, `absent` (not enabled), `not-ready` (its
 * settings not loaded yet) or `different` (not the shape this knows: left alone).
 */
export function navigatorShape(nn: unknown): NavigatorPlugin | 'absent' | 'not-ready' | 'different' {
	if (!nn || typeof nn !== 'object') return 'absent'
	const found = nn as Partial<NavigatorPlugin>
	if (found.settings === undefined || found.settings === null) return 'not-ready'
	const fits =
		Array.isArray(found.settings.vaultProfiles) &&
		found.settings.vaultProfiles.every((profile) => Array.isArray(profile?.hiddenFileNames) && profile.hiddenFileNames.every((entry) => typeof entry === 'string')) &&
		typeof found.settingsController?.getPersistableSettings === 'function' &&
		typeof found.onSettingsUpdate === 'function' &&
		typeof found.registerSettingsUpdateListener === 'function' &&
		typeof found.unregisterSettingsUpdateListener === 'function'
	return fits ? (found as NavigatorPlugin) : 'different'
}

/** Hides PDFs' notes in one Notebook Navigator at a time (see the file's notes). */
export interface NavigatorHider {
	/**
	 * Joins the Notebook Navigator `navigator()` gives now (leaving one joined before, as a reloaded Notebook
	 * Navigator is a new object), or leaves when `wanted()` is false.
	 * @returns what Notebook Navigator was: `joined`, or why not (`navigatorShape`); `off` when not wanted
	 */
	connect(): 'joined' | 'off' | 'absent' | 'not-ready' | 'different'
	/** Takes the globs out again and gives Notebook Navigator its own save back. */
	leave(): void
}

/**
 * @param navigator - Notebook Navigator's plugin object, or undefined when it isn't enabled
 * @param wanted - whether the notes are to be hidden now
 * @param later - runs a function after the current one (Notebook Navigator is told to re-read its settings outside
 *   its own settings listeners)
 */
export function createNavigatorHider(navigator: () => unknown, wanted: () => boolean, later: (run: () => void) => void): NavigatorHider {
	/** What joining one Notebook Navigator holds; `left` once it was left (a wrapper still in place then saves as is). */
	interface Joined {
		nn: NavigatorPlugin
		/** The companion globs each profile (by `id`) had as its own, the person's: never taken out of it. */
		own: Map<string, readonly string[]>
		/** Whether profiles seen now are seen on joining (what they hold is their own). */
		joining: boolean
		left: boolean
		/** Its save as wrapped, as it was, and whether that was the controller's own property (else its class's). */
		wrapped: () => Record<string, unknown>
		original: () => Record<string, unknown>
		hadOwn: boolean
	}
	let joined: Joined | null = null
	let telling = false

	/**
	 * The globs a profile is to lose: those not its own. Its own are fixed when its `id` is first seen (see the file's
	 * notes); a profile without an `id` has none.
	 */
	const notOwn = (state: Joined, profile: NavigatorProfile): readonly string[] => {
		const id = typeof profile?.id === 'string' ? profile.id : null
		let own: readonly string[] = []
		if (id !== null) {
			const known = state.own.get(id)
			if (known) own = known
			else {
				const held = Array.isArray(profile.hiddenFileNames) ? companionPatternsIn(profile.hiddenFileNames) : []
				const anyOwn = new Set([...state.own.values()].flat())
				own = state.joining ? held : held.filter((pattern) => anyOwn.has(pattern))
				state.own.set(id, own)
			}
		}
		return companionNamePatterns.filter((pattern) => !own.includes(pattern))
	}

	/** Has Notebook Navigator's views read its settings again, once, after the current turn. */
	const tell = (nn: NavigatorPlugin) => {
		if (telling) return
		telling = true
		later(() => {
			telling = false
			if (joined?.nn === nn) nn.onSettingsUpdate()
		})
	}

	/** Puts the globs into every profile lacking them (its settings reloaded from sync, a reset or an import are new profiles). */
	const putIn = () => {
		if (!joined) return
		let changed = false
		for (const profile of joined.nn.settings.vaultProfiles) {
			if (!Array.isArray(profile?.hiddenFileNames)) continue
			// (Seen before the globs go in, so what it holds now is what it is judged by.)
			notOwn(joined, profile)
			const list = withCompanionPatterns(profile.hiddenFileNames)
			if (!list) continue
			profile.hiddenFileNames = list
			changed = true
		}
		if (changed) tell(joined.nn)
	}

	const leave = () => {
		if (!joined) return
		const state = joined
		joined = null
		const { nn, wrapped, original, hadOwn } = state
		const controller = nn.settingsController as unknown as Record<string, unknown>
		// Wrapped again by someone since: left in place, saving as is from now on (`left`).
		if (controller.getPersistableSettings === wrapped) {
			if (hadOwn) controller.getPersistableSettings = original
			else delete controller.getPersistableSettings
		}
		nn.unregisterSettingsUpdateListener(listenerId)
		let changed = false
		// Every profile there is now, copies made meanwhile included.
		for (const profile of nn.settings?.vaultProfiles ?? []) {
			if (!Array.isArray(profile?.hiddenFileNames)) continue
			const list = withoutCompanionPatterns(profile.hiddenFileNames, notOwn(state, profile))
			if (list === profile.hiddenFileNames) continue
			profile.hiddenFileNames = [...list]
			changed = true
		}
		state.left = true
		// (A Notebook Navigator unloaded meanwhile ignores this: its `onSettingsUpdate` stops while unloading.)
		if (changed) nn.onSettingsUpdate()
	}

	const connect = () => {
		const shape = wanted() ? navigatorShape(navigator()) : 'off'
		if (joined && joined.nn !== shape) leave()
		if (typeof shape === 'string') return shape
		if (!joined) {
			const controller = shape.settingsController
			const hadOwn = Object.prototype.hasOwnProperty.call(controller, 'getPersistableSettings')
			const original = controller.getPersistableSettings
			const state: Joined = { nn: shape, own: new Map(), joining: true, left: false, wrapped: () => ({}), original, hadOwn }
			// Every profile it saves, by `id`: it may save copies, or before its settings listeners run.
			state.wrapped = function (this: unknown) {
				const record = original.call(this)
				return state.left ? record : persistableWithout(record, (profile) => notOwn(state, profile))
			}
			controller.getPersistableSettings = state.wrapped
			joined = state
			shape.registerSettingsUpdateListener(listenerId, putIn)
			putIn()
			state.joining = false
			return 'joined' as const
		}
		putIn()
		return 'joined' as const
	}

	return { connect, leave }
}

/**
 * Shows a PDF and its notes as one row in Notebook Navigator (see the file's notes): the mark while the PDF feature
 * and the Notebook Navigator integration are on, the notes hidden while "Hide annotation notes" is on too. Does
 * nothing without Notebook Navigator.
 * @param enabled - whether the PDF feature is on
 */
export function registerNavigatorPairs(plugin: OxidianPlugin, enabled: () => boolean): void {
	const { app } = plugin
	const integrated = () => enabled() && plugin.settings.data.integrations.notebookNavigator

	// ── The mark on annotated PDFs ──
	const style = document.head.createEl('style', { attr: { id: marksId } })
	plugin.register(() => style.remove())
	const mark = () => {
		const css = integrated() ? annotationMarksCss(annotatedPdfs(app.vault.getFiles().map((file) => file.path))) : ''
		if (style.textContent !== css) style.textContent = css
	}
	const markSoon = debounce(mark, 300, true)
	plugin.register(() => markSoon.cancel())
	app.workspace.onLayoutReady(mark)
	// Only names matter: a companion or PDF made, deleted or renamed (a move of the pair is two renames).
	const touches = (path: string) => /\.pdf$/i.test(path) || pdfPathForCompanion(path) !== null
	const madeOrDeleted = (file: { path: string }) => {
		if (app.workspace.layoutReady && touches(file.path)) markSoon()
	}
	plugin.registerEvent(app.vault.on('create', madeOrDeleted))
	plugin.registerEvent(app.vault.on('delete', madeOrDeleted))
	plugin.registerEvent(
		app.vault.on('rename', (file, oldPath) => {
			if (touches(file.path) || touches(oldPath)) markSoon()
		})
	)

	// ── The notes hidden in Notebook Navigator's lists ──
	const hider = createNavigatorHider(
		() => (app as unknown as { plugins?: { plugins?: Record<string, unknown> } }).plugins?.plugins?.['notebook-navigator'],
		() => integrated() && plugin.settings.data.pdf.hideCompanions,
		(run) => window.setTimeout(run, 0)
	)
	/** Notebook Navigator objects already reported (once each) as not the shape this knows. */
	const warned = new WeakSet<object>()
	let unloaded = false
	let retry: number | null = null
	let attempts = 0
	const connect = () => {
		if (unloaded) return
		const result = hider.connect()
		if (result === 'different') {
			const nn = (app as unknown as { plugins: { plugins: Record<string, object> } }).plugins.plugins['notebook-navigator']
			if (!warned.has(nn)) {
				warned.add(nn)
				console.warn('[Oxidian] Notebook Navigator changed; PDF annotation notes are left showing in it.')
			}
		}
		// Its settings load after Obsidian's layout is ready, sometimes with retries of its own.
		if (result === 'not-ready' && retry === null && attempts++ < 20) {
			retry = window.setTimeout(() => {
				retry = null
				connect()
			}, 3000)
		}
	}

	app.workspace.onLayoutReady(connect)
	const connectSoon = debounce(connect, 1000, true)
	plugin.registerEvent(app.workspace.on('layout-change', connectSoon))
	plugin.register(
		plugin.settings.onChange(() => {
			connect()
			mark()
		})
	)
	plugin.register(() => {
		unloaded = true
		connectSoon.cancel()
		if (retry !== null) window.clearTimeout(retry)
		hider.leave()
	})
}
