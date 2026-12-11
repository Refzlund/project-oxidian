import type { App, TFile } from 'obsidian'
import { getProperty, hasProperty, isPlainObject } from '../../shared/frontmatter'
import { evaluateNote, type Evaluation, type NoteContext } from './evaluate'
import { formatValue, pendingJob, type Resolver, type Result } from './expression'
import { variableKey, type ReferenceSize, type ReferenceTarget } from './reference'
import { ValuesRefresh, workspaceTargets, type RefreshTimers } from './refresh'
import { exactVariablesProperty, savedVariable, variablesProperty } from './saved-values'
import { scan, type Scan } from './scan'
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
	#evaluations = new WeakMap<Scan, { generation: number; path: string; evaluation: Evaluation }>()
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

	/** Notes whose last evaluation had an answer still being worked out (see `evaluate`). */
	#pending = new Set<string>()

	/**
	 * Refreshes notes when values arrive later: a spreadsheet's text, a maths job's answer (`refresh.ts`).
	 * Request one here; never redraw panes directly.
	 */
	readonly refresh: ValuesRefresh

	/** @param timers - the refresh's timers; the window's by default (tests pass their own) */
	constructor(app: App, timers?: RefreshTimers) {
		this.#app = app
		this.refresh = new ValuesRefresh(workspaceTargets(app, () => this.invalidate()), () => this.#pending, timers)
	}

	/** The notes whose last evaluation had an answer still being worked out: those a job's answer refreshes. */
	get pendingPaths(): ReadonlySet<string> {
		return this.#pending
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
	 * Evaluates a scanned note. Results are kept per scan until `invalidate()` (any metadata change),
	 * because Reading view asks once per section of the same note and equations are costly to solve.
	 * Side effects: records whether the note has answers still being worked out (`pendingPaths`), from
	 * its statements and answers, and from each value read from the evaluation later (a `{{=…}}` is
	 * worked out only when drawn).
	 */
	evaluate(noteScan: Scan, sourcePath: string): Evaluation {
		const cached = this.#evaluations.get(noteScan)
		if (cached && cached.generation === this.#generation && cached.path === sourcePath) return cached.evaluation
		const evaluation = this.#notingPending(sourcePath, evaluateNote(noteScan, this.contextFor(sourcePath)))
		this.#evaluations.set(noteScan, { generation: this.#generation, path: sourcePath, evaluation })
		return evaluation
	}

	/** `evaluation`, with each result it gives noted in `pendingPaths` when it is still being worked out. */
	#notingPending(path: string, evaluation: Evaluation): Evaluation {
		const results = [...evaluation.assignments, ...evaluation.answers].map(({ result }) => result)
		if (results.some(pendingJob)) this.#pending.add(path)
		else this.#pending.delete(path)

		const noted = (result: Result) => {
			if (pendingJob(result)) this.#pending.add(path)
			return result
		}
		return {
			...evaluation,
			valueAt: (name, position) => noted(evaluation.valueAt(name, position)),
			resolve: (target, position) => noted(evaluation.resolve(target, position)),
			answer: (query) => noted(evaluation.answer(query))
		}
	}

	/** Values elsewhere may have changed (frontmatter, other notes, settings): evaluate again next time. */
	invalidate() {
		this.#generation++
	}

	/** Changes with every `invalidate()`; rendered values from an older generation may look different now (e.g. an image's shape). */
	get generation() {
		return this.#generation
	}

	contextFor(sourcePath: string): NoteContext {
		const own = this.#app.vault.getFileByPath(sourcePath)
		const reader = this.sheetBlockReader
		return {
			external: (target) => this.external(target, own, sourcePath),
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

const unknownVariable = (name: string, note?: string): Result => ({
	error: `No variable $${name}${note ? ` in "${note}"` : ''}`
})

export { formatValue }
