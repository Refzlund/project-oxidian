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

import { complexFunctions } from '../../../math/functions/complex'
import { constantFunctions } from '../../../math/functions/constants'
import { withExactImplementations } from '../../../math/functions/exact-impls'
import { exactlyFunctions } from '../../../math/functions/exactly'
import { linearFunctions } from '../../../math/functions/linear'
import { numberTheoryFunctions } from '../../../math/functions/number-theory'
import { optimisationFunctions } from '../../../math/functions/optimise'
import { sampleFunctions } from '../../../math/functions/samples'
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

/** Every function, by its upper-case name. */
export const functionDefinitions: ReadonlyMap<string, FunctionDefinition> = byName(
	withExactImplementations([
		...mathFunctions,
		...symbolicFunctions,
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
		...sampleFunctions
	])
)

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
