/*
	──────────────────────────────
	      Function registry
	──────────────────────────────
	Every spreadsheet function by name, with the signature and description the formula editor
	shows while typing. One library serves cells, note formulas and drawings ("Formulas in
	spreadsheets": this task owns the library).

	→ NOTE: some implementations (PMT, FV, PV, IRR, RATE, several distributions, Bessel) come
	  from formula.js (https://github.com/formulajs/formulajs), MIT licensed, © Formulajs. Each one
	  used is checked against Google Sheets' answers in the tests; see `formulajs.ts`.
*/

import { calculusFunctions } from '../../../math/functions/calculus'
import { complexFunctions } from '../../../math/functions/complex'
import { constantFunctions } from '../../../math/functions/constants'
import { differentialFunctions } from '../../../math/functions/differential'
import { withExactImplementations } from '../../../math/functions/exact-impls'
import { exactlyFunctions } from '../../../math/functions/exactly'
import { linearFunctions } from '../../../math/functions/linear'
import { numberTheoryFunctions } from '../../../math/functions/number-theory'
import { optimisationFunctions } from '../../../math/functions/optimise'
import { sampleFunctions } from '../../../math/functions/samples'
import { solveFunctions } from '../../../math/functions/solve'
import { symbolicFunctions } from '../../../math/functions/symbolic'
import { arrayFunctions } from './array'
import { conditionalFunctions } from './conditional'
import { convertFunctions } from './convert'
import { dateFunctions } from './date'
import type { FunctionDefinition } from './definition'
import { discreteDistributionFunctions } from './discrete-distributions'
import { distributionFunctions } from './distributions'
import { financialFunctions } from './financial'
import { hypothesisTestFunctions } from './hypothesis-tests'
import { infoFunctions } from './info'
import { leastSquaresFunctions } from './least-squares'
import { logicalFunctions } from './logical'
import { lookupFunctions } from './lookup'
import { mathFunctions } from './math'
import { matrixFunctions } from './matrix'
import { radixFunctions } from './radix'
import { rankingFunctions } from './ranking'
import { referenceFunctions } from './references'
import { regexFunctions } from './regex'
import { regressionFunctions } from './regression'
import { specialFunctions } from './special'
import { statisticsFunctions } from './statistics'
import { textFunctions } from './text'
import { trigonometryFunctions } from './trigonometry'

/**
 * A real `Map` that fills itself from `build` on the first use of any member, and keeps it.
 * It is a `Map` (not a read-only facade) because development builds and tests add functions to the
 * registry through a cast (`installFunction`, `useTreeFunctions`); shipped code sees it read-only.
 */
class LazyMap<K, V> extends Map<K, V> {
	/** Makes the contents; dropped once called, which also marks the map as filled. */
	#build: (() => ReadonlyMap<K, V>) | undefined

	/** @param build - makes the contents; called once, at the first use of any member. */
	constructor(build: () => ReadonlyMap<K, V>) {
		super()
		this.#build = build
	}

	/** Fills the map from `build` the first time any member is used. */
	#fill(): void {
		const build = this.#build
		if (!build) return
		this.#build = undefined
		for (const [key, value] of build()) super.set(key, value)
	}

	override get size(): number {
		this.#fill()
		return super.size
	}
	override get(key: K): V | undefined {
		this.#fill()
		return super.get(key)
	}
	override has(key: K): boolean {
		this.#fill()
		return super.has(key)
	}
	override set(key: K, value: V): this {
		this.#fill()
		return super.set(key, value)
	}
	override delete(key: K): boolean {
		this.#fill()
		return super.delete(key)
	}
	override clear(): void {
		this.#build = undefined
		super.clear()
	}
	override forEach(callback: (value: V, key: K, map: Map<K, V>) => void, thisArg?: unknown): void {
		this.#fill()
		super.forEach(callback, thisArg)
	}
	override entries(): MapIterator<[K, V]> {
		this.#fill()
		return super.entries()
	}
	override keys(): MapIterator<K> {
		this.#fill()
		return super.keys()
	}
	override values(): MapIterator<V> {
		this.#fill()
		return super.values()
	}
	override [Symbol.iterator](): MapIterator<[K, V]> {
		this.#fill()
		return super[Symbol.iterator]()
	}
}

/**
 * The map `build` makes, built on first use (see `functionDefinitions`).
 * @param build - makes the map; called once.
 */
function lazyMap<K, V>(build: () => ReadonlyMap<K, V>): ReadonlyMap<K, V> {
	return new LazyMap(build)
}

/**
 * Every function, by its upper-case name.
 *
 * → GOTCHA: built on first use, not while this module loads. Function modules reach back into the
 * engine (registry → exactly → … → note-syntax → parse → registry, and symbolic → registry), so at
 * load time some of the lists below may not be initialised yet, depending on which file a run imports
 * first. Building lazily makes every such cycle harmless as long as nothing calls the registry during
 * module evaluation. Don't turn this back into an eager constant.
 */
export const functionDefinitions: ReadonlyMap<string, FunctionDefinition> = lazyMap(() => byName(
	withExactImplementations([
		...mathFunctions,
		...symbolicFunctions,
		...solveFunctions,
		...calculusFunctions,
		...trigonometryFunctions,
		...conditionalFunctions,
		...statisticsFunctions,
		...rankingFunctions,
		...regressionFunctions,
		...logicalFunctions,
		...infoFunctions,
		...textFunctions,
		...regexFunctions,
		...dateFunctions,
		...lookupFunctions,
		...referenceFunctions,
		...arrayFunctions,
		...financialFunctions,
		...specialFunctions,
		...radixFunctions,
		...convertFunctions,
		...distributionFunctions,
		...discreteDistributionFunctions,
		...hypothesisTestFunctions,
		...leastSquaresFunctions,
		...matrixFunctions,
		...exactlyFunctions,
		...complexFunctions,
		...linearFunctions,
		...numberTheoryFunctions,
		...constantFunctions,
		...optimisationFunctions,
		...sampleFunctions,
		...differentialFunctions
	])
))

/** Definitions by name; a name defined twice is a bug (the later one would silently win), so it throws. */
function byName(definitions: FunctionDefinition[]): Map<string, FunctionDefinition> {
	const map = new Map<string, FunctionDefinition>()
	for (const definition of definitions) {
		if (map.has(definition.name)) throw new Error(`Spreadsheet function ${definition.name} is defined twice.`)
		map.set(definition.name, definition)
	}
	return map
}

/** What the formula editor shows for one function. */
export interface FunctionHint {
	name: string
	category: FunctionDefinition['category']
	/** `ROUND(value, [places])`. */
	signature: string
	/** One sentence. */
	description: string
}

/**
 * Functions whose name starts with `prefix` (any case), alphabetically, for autocomplete.
 * An empty prefix lists them all.
 */
export function functionsStartingWith(prefix: string): FunctionHint[] {
	const upper = prefix.toUpperCase()
	return [...functionDefinitions.values()]
		.filter((definition) => definition.name.startsWith(upper))
		.sort((a, b) => a.name.localeCompare(b.name))
		.map(({ name, category, signature, description }) => ({ name, category, signature, description }))
}
