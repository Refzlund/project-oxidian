import type { App, TFile } from 'obsidian'
import { getProperty, hasProperty, isPlainObject } from '../../shared/frontmatter'
import { evaluateNote, type Evaluation, type NoteContext } from './evaluate'
import { jobWatch, notePending, watching } from '../math/jobs'
import { formatValue, type Resolver, type Result } from './expression'
import { variableKey, type ReferenceSize, type ReferenceTarget } from './reference'
import { ValuesRefresh, workspaceTargets, type RefreshTimers } from './refresh'
import { exactVariablesProperty, isSavedVariablesProperty, savedVariable, variablesProperty } from './saved-values'
import { scan, type Scan } from './scan'
import { seededSource, seedOf, withVolatile, type VolatileSource } from './volatile'
import type { SheetRangeReference } from '../sheets/address'

export { variablesProperty }

export interface RenderInfo {
	/** The note the value was read from. */
	notePath: string
	/** The property the value came from (normal properties only). */
	property?: string
	/** The reference's options, after `|` (`{{Picture|100|circle}}`); empty for `{{Picture|}}`, undefined without a `|`. */
	options?: readonly string[]
	/** Saves a new size into the reference's options; only where the note can be edited (Live Preview). */
	onResize?: (size: ReferenceSize) => void
}

/** Turns a value into something richer than text (e.g. an image), or returns null to decline. */
export type ValueRenderer = (value: unknown, info: RenderInfo) => HTMLElement | null

/** Reads variables and properties from the vault, and evaluates notes. Shared by all variable views. */
export class VariablesService {
	#app: App
	#renderers: ValueRenderer[] = []
	#last: { path: string; text: string; scan: Scan } | null = null
	#evaluations = new WeakMap<Scan, { generation: number; pathGeneration: number; path: string; evaluation: Evaluation }>()
	#generation = 0

	/**
	 * Reads cells of a spreadsheet note (`{{Budget:A1:C4}}`), set by the spreadsheet feature. Returns null
	 * when the file isn't a spreadsheet, so the reference reads a property instead. A range's value is a
	 * 2D array of cell values; one cell's is the value itself.
	 */
	cellReader: ((file: TFile, cells: SheetRangeReference) => Result | null) | null = null

	/**
	 * Works out the named cells of an `oxidian-sheet` block inside a note, set by the spreadsheet feature.
	 * `resolver` sees the note's values above the block. Returns none for blocks it doesn't own (such as
	 * a spreadsheet note's own sheet, whose named cells reach `variables` another way).
	 */
	sheetBlockReader: ((file: TFile, source: string, resolver: Resolver) => { name: string; result: Result }[]) | null = null

	/**
	 * Adds a source of a note's own variables beyond its text (a spreadsheet's named cells), which are saved
	 * to the note's `variables` property with the text's own. The provider returns an empty map for notes
	 * it doesn't own. Its values win over the text's when both define a name.
	 */
	addValueProvider(provider: (file: TFile, text: string) => ReadonlyMap<string, Result>) {
		this.#providers.push(provider)
	}

	/** Every provider's values for a note (see `addValueProvider`). */
	providedValues(file: TFile, text: string): Map<string, Result> {
		const values = new Map<string, Result>()
		for (const provider of this.#providers) for (const [name, result] of provider(file, text)) values.set(name, result)
		return values
	}

	#providers: ((file: TFile, text: string) => ReadonlyMap<string, Result>)[] = []

	/** The jobs each note's evaluations are waiting for, by note path (see `evaluate`). */
	#waiting = new Map<string, Set<string>>()

	/** Bumped for one note by `invalidatePaths`: that note's evaluations are worked out again. */
	#pathGenerations = new Map<string, number>()

	/** What RAND and NOW read in notes until the next `invalidate` (`volatile.ts`). */
	#volatile = { seed: freshSeed(), now: new Date() }

	/** Each note as last seen apart from its own saved variables (`fingerprintOf`), by path (`noteChanged`). */
	#fingerprints = new Map<string, number>()

	/**
	 * Refreshes notes when values arrive later: a spreadsheet's text, a maths job's answer (`refresh.ts`).
	 * Request one here; never redraw panes directly.
	 */
	readonly refresh: ValuesRefresh

	/** @param timers - the refresh's timers; the window's by default (tests pass their own) */
	constructor(app: App, timers?: RefreshTimers) {
		this.#app = app
		const invalidate = (paths: ReadonlySet<string> | null) => (paths ? this.invalidatePaths(paths) : this.invalidate())
		this.refresh = new ValuesRefresh(workspaceTargets(app, invalidate), (keys) => this.takeWaiting(keys), timers)
	}

	/** The notes whose evaluations are waiting for a job's answer (one that gave up included, until tried again). */
	get pendingPaths(): ReadonlySet<string> {
		return new Set([...this.#waiting].filter(([, keys]) => keys.size > 0).map(([path]) => path))
	}

	/**
	 * @description The notes waiting for any of `keys`, which stop waiting for them: the refresh those
	 * answers cause evaluates them again, which records what they still wait for.
	 * @param keys - the jobs whose answers changed (`MathJobs.onChange`)
	 */
	takeWaiting(keys: ReadonlySet<string>): Set<string> {
		const paths = new Set<string>()
		for (const [path, waiting] of this.#waiting) {
			for (const key of keys) {
				if (!waiting.delete(key)) continue
				paths.add(path)
			}
			if (waiting.size === 0) this.#waiting.delete(path)
		}
		return paths
	}

	/** Lets other features render values, e.g. Image Properties renders images. */
	addRenderer(renderer: ValueRenderer) {
		this.#renderers.push(renderer)
	}

	get renderers(): readonly ValueRenderer[] {
		return this.#renderers
	}

	scan(text: string, sourcePath: string): Scan {
		if (this.#last && this.#last.path === sourcePath && this.#last.text === text) return this.#last.scan
		const result = scan(text)
		this.#last = { path: sourcePath, text, scan: result }
		return result
	}

	/**
	 * Evaluates a scanned note. Results are kept per scan until `invalidate()` (any metadata change) or
	 * `invalidatePaths` (for this note), because Reading view asks once per section of the same note and
	 * equations are costly to solve. Side effects: records the jobs the note waits for (`pendingPaths`,
	 * `takeWaiting`), from its statements and from each value read from the evaluation later.
	 */
	evaluate(noteScan: Scan, sourcePath: string): Evaluation {
		const cached = this.#evaluations.get(noteScan)
		const pathGeneration = this.#pathGenerations.get(sourcePath) ?? 0
		const current = cached && cached.generation === this.#generation && cached.pathGeneration === pathGeneration && cached.path === sourcePath
		if (current) return cached.evaluation
		const evaluation = this.#watched(sourcePath, this.#evaluating(sourcePath, 'note', () => evaluateNote(noteScan, this.contextFor(sourcePath))))
		this.#evaluations.set(noteScan, { generation: this.#generation, pathGeneration, path: sourcePath, evaluation })
		return evaluation
	}

	/**
	 * `evaluation`, with each value read from it later worked out the same way as the note (`#evaluating`):
	 * a `{{=…}}` is worked out only when drawn.
	 */
	#watched(path: string, evaluation: Evaluation): Evaluation {
		return {
			...evaluation,
			valueAt: (name, position) => this.#evaluating(path, position, () => evaluation.valueAt(name, position)),
			resolve: (target, position) => this.#evaluating(path, position, () => evaluation.resolve(target, position)),
			answer: (query) => this.#evaluating(path, query.start, () => evaluation.answer(query))
		}
	}

	/**
	 * Runs part of a note's evaluation: RAND and NOW read the note's seeded source for `place` (so the same
	 * place gets the same values until `invalidate`), and every job it waits for is added to what the note
	 * waits for (never replacing it: an earlier evaluation's `{{=…}}` may still be waiting).
	 * @param place - `'note'` for the whole note, else the position a value is read at
	 */
	#evaluating<T>(path: string, place: number | 'note', evaluate: () => T): T {
		const watch = jobWatch()
		const source = seededSource(seedOf(this.#volatile.seed, path, place), this.#volatile.now)
		const value = withVolatile(source, () => watching(watch, evaluate))
		if (watch.waiting.size) {
			const waiting = this.#waiting.get(path) ?? new Set<string>()
			for (const key of watch.waiting) waiting.add(key)
			this.#waiting.set(path, waiting)
		}
		return value
	}

	/**
	 * @description RAND and NOW for a value worked out outside the note's own evaluation (a chart's cells, a
	 * plot's sample, a drawing's setting, a spreadsheet note's workbook), at `place` in note `path`: the
	 * same values for the same place until they are drawn afresh (`invalidate`), as the note's own are.
	 * @param place - what is worked out there, the same each time it is drawn (a block's position and a sample)
	 */
	volatileAt(path: string, place: string | number): VolatileSource {
		return seededSource(seedOf(this.#volatile.seed, path, 'outside', place), this.#volatile.now)
	}

	/**
	 * Values elsewhere may have changed (frontmatter, other notes, settings): evaluate again next time,
	 * with RAND and NOW drawn afresh.
	 */
	invalidate() {
		this.#generation++
		this.#volatile = { seed: freshSeed(), now: new Date() }
	}

	/**
	 * @description A note's metadata changed: evaluate every note again next time (values come from other
	 * notes). RAND and NOW are drawn afresh, unless all that changed is the note's own saved variables:
	 * saving writes those, and drawing afresh then would change the values just saved and save again, for
	 * ever (each write synced to other devices). Side effects: tells `onNoteChanged` listeners which it was.
	 * @param text - the note's text now
	 * @param frontmatter - its properties now
	 */
	noteChanged(file: TFile, text: string, frontmatter: Record<string, unknown> | undefined) {
		const fingerprint = fingerprintOf(text, frontmatter)
		const savedOnly = this.#fingerprints.get(file.path) === fingerprint
		this.#fingerprints.set(file.path, fingerprint)
		if (savedOnly) this.#generation++
		else this.invalidate()
		for (const listener of [...this.#noteListeners]) listener(file, savedOnly)
	}

	/**
	 * @description Calls `listener` after each note change `noteChanged` judged (so after evaluations were
	 * dropped), with whether only the note's own saved variables changed: saving listens here, and writes
	 * nothing for such a change.
	 * @returns a function that stops the calls
	 */
	onNoteChanged(listener: (file: TFile, savedOnly: boolean) => void): () => void {
		this.#noteListeners.add(listener)
		return () => void this.#noteListeners.delete(listener)
	}

	#noteListeners = new Set<(file: TFile, savedOnly: boolean) => void>()

	/**
	 * @description Records a note as it is now, so that its next change, if it only writes the saved
	 * variables, keeps RAND and NOW (`noteChanged`): for saving, which may write a note this session hasn't
	 * seen change (**Save variables again**).
	 */
	noteSeen(path: string, text: string, frontmatter: Record<string, unknown> | undefined) {
		this.#fingerprints.set(path, fingerprintOf(text, frontmatter))
	}

	/**
	 * @description Values only these notes read may have changed (answers they were waiting for arrived):
	 * evaluate them again next time, keeping RAND and NOW as they were.
	 */
	invalidatePaths(paths: Iterable<string>) {
		for (const path of paths) this.#pathGenerations.set(path, (this.#pathGenerations.get(path) ?? 0) + 1)
	}

	/** Changes with every `invalidate()`; rendered values from an older generation may look different now (e.g. an image's shape). */
	get generation() {
		return this.#generation
	}

	contextFor(sourcePath: string): NoteContext {
		const own = this.#app.vault.getFileByPath(sourcePath)
		const reader = this.sheetBlockReader
		return {
			// A value another note or a sheet is still working out: this note waits for that job too.
			external: (target) => notingPending(this.external(target, own, sourcePath)),
			isThisNote: (note) => this.#app.metadataCache.getFirstLinkpathDest(note, sourcePath)?.path === sourcePath,
			...(reader && own ? { sheetBlock: (source: string, resolver: Resolver) => reader(own, source, resolver) } : {})
		}
	}

	frontmatterOf(file: TFile): Record<string, unknown> | undefined {
		return this.#app.metadataCache.getFileCache(file)?.frontmatter
	}

	/**
	 * Another note's variable, as saved by that note's own text (see `sync.ts`): its `variables` entry, or the
	 * full form in `variables exact` while that still matches it (`saved-values.ts`).
	 */
	storedVariable(file: TFile, name: string, label?: string): Result {
		const frontmatter = this.frontmatterOf(file)
		const stored = getProperty(frontmatter, variablesProperty)
		if (isPlainObject(stored)) {
			const exact = getProperty(frontmatter, exactVariablesProperty)
			for (const key of [variableKey(name), name]) {
				if (key in stored) return { value: savedVariable(stored[key], isPlainObject(exact) ? exact[key] : undefined), from: file.path }
			}
		}
		return unknownVariable(name, label)
	}

	private external(target: ReferenceTarget, own: TFile | null, sourcePath: string): Result {
		let file = own
		if (target.note) {
			file = this.#app.metadataCache.getFirstLinkpathDest(target.note, sourcePath)
			if (!file || file.extension !== 'md') return { error: `No note "${target.note}"` }
		}
		if (!file) return { error: 'This note is not saved yet' }

		if (target.kind === 'variable') return this.storedVariable(file, target.name, target.note)

		// `{{Budget:A6}}`: cells, when the note is a spreadsheet; any other note reads the property `A6`, and
		// `{{Report:$FY2025}}` keeps meaning the variable `$FY2025` there, as it did before cells existed.
		if (target.cells) {
			const cells = this.cellReader?.(file, target.cells)
			if (cells) return cells
			const variable = /^\$([\p{L}_][\p{L}\p{N}_]*)$/u.exec(target.name)
			if (variable) return this.storedVariable(file, variable[1], target.note)
		}

		const frontmatter = this.frontmatterOf(file)
		if (!hasProperty(frontmatter, target.name)) {
			return { error: `No property "${target.name}"${target.note ? ` in "${target.note}"` : ''}` }
		}
		return { value: getProperty(frontmatter, target.name), from: file.path, property: target.name }
	}
}

/** A result read into a note's evaluation: a pending one is recorded in the running watches (`notePending`). */
function notingPending(result: Result): Result {
	if ('error' in result && result.job) notePending(result.job, result.error)
	return result
}

/** A new seed for RAND in notes. */
const freshSeed = () => Math.floor(Math.random() * 2 ** 32)

/** A note's frontmatter block at the start of its text (Obsidian reads only one there). */
const frontmatterBlock = /^---\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(\r?\n|$)/

/**
 * A note as far as anything but its own saved variables tells (`noteChanged`): its text after the
 * properties, and every property except `variables` and `variables exact`, as one hash.
 */
function fingerprintOf(text: string, frontmatter: Record<string, unknown> | undefined): number {
	const properties = Object.entries(frontmatter ?? {}).filter(([name]) => !isSavedVariablesProperty(name))
	return seedOf(text.replace(frontmatterBlock, ''), JSON.stringify(properties))
}

const unknownVariable = (name: string, note?: string): Result => ({
	error: `No variable $${name}${note ? ` in "${note}"` : ''}`
})

export { formatValue }
