/*
	──────────────────────────────
	   Physical constants
	──────────────────────────────
	`CONST("c")` is the speed of light, 299792458 m/s, as a quantity in its SI unit, so it calculates with
	units (`CONST("c") * 2 s` is 599584916 m, `CONST("G") in m^3/(kg*s^2)` converts). Every constant is
	named by its symbol (`c`, `G`, `NA`) or by name, in any case (`CONST("speed of light")`). Port Tahoe Math
	extras; the form was chosen under the Math goal and is recorded in [[Unit conversions]] (Unit names).

	→ KEY: a function, not bare letters: `c` is centi and a cup, `h` the hour, `G` giga, `e` Euler's number,
	  and all of them are ordinary words. The symbols no sentence writes (`c₀`, `ħ`, `N_A`, `m_e`…) are read
	  bare in note maths too, as calls of CONST (`variables/note-syntax/constants.ts`).
	→ KEY: the values are CODATA 2018 (E. Tiesinga, P. J. Mohr, D. B. Newell, B. N. Taylor, "CODATA
	  recommended values of the fundamental physical constants: 2018", Rev. Mod. Phys. 93, 025010 (2021);
	  NIST, https://physics.nist.gov/cuu/Constants/), each written as listed there. Since the SI's 2019
	  redefinition, c, h, e, k and N_A are exact, and so are ħ, R, F and σ worked out from them (CODATA lists
	  them to the digits given). The standard gravity g is exact by convention (3rd CGPM, 1901).
	→ NOTE: `CONST("e")` is the elementary charge, as physics writes it; Euler's number is `e` in note maths
	  (`notation.ts`) and `EXP(1)`.
	→ NOTE: a coulomb is written `A·s` and a farad per metre `A^2·s^4/(kg·m^3)`: the unit table holds neither
	  `C` (centi and Celsius make it unsafe) nor `F` (Fahrenheit).
	→ NOTE: CONST is no Google Sheets function (`registry-names.test.ts`). In a `=` formula it gives the same
	  quantity, as units' values do there.
*/

import { define, type FunctionDefinition } from '../../sheets/engine/functions/definition'
import { err, toScalar, type Value } from '../../sheets/engine/values'
import { quantity } from '../value'

/** One physical constant. */
export interface PhysicalConstant {
	/** Its CODATA symbol, written as CONST takes it (`c`, `NA`, `hbar`). */
	readonly symbol: string
	/** Its name, for CONST and for messages. */
	readonly name: string
	/** Its value in the SI unit `unit`, as CODATA 2018 lists it. */
	readonly value: number
	/** The unit, as the unit table writes it (it reads back with `parseUnit`); empty for a plain number. */
	readonly unit: string
	/** Other symbols CONST takes it by, matched as written (`ħ`, `k_B`): case matters, as `g` and `G` differ. */
	readonly symbols: readonly string[]
	/** Other names CONST takes it by, in any case (`boltzmann`); its `name` is one too. */
	readonly names: readonly string[]
}

/** The constants, CODATA 2018 (see the KEY above); "exact" marks a value fixed by the SI's definitions. */
export const physicalConstants: readonly PhysicalConstant[] = [
	// Exact: the metre is defined by it.
	{ symbol: 'c', name: 'speed of light in vacuum', value: 299792458, unit: 'm/s', symbols: ['c0', 'c₀'], names: ['speed of light', 'light speed'] },
	// Exact: the kilogram is defined by it.
	{ symbol: 'h', name: 'Planck constant', value: 6.62607015e-34, unit: 'J·s', symbols: [], names: ['planck', 'planck constant'] },
	// h / 2π, as CODATA lists it.
	{ symbol: 'hbar', name: 'reduced Planck constant', value: 1.054571817e-34, unit: 'J·s', symbols: ['ħ'], names: ['reduced planck constant', 'dirac constant'] },
	// Exact: the ampere is defined by it.
	{ symbol: 'e', name: 'elementary charge', value: 1.602176634e-19, unit: 'A·s', symbols: [], names: ['elementary charge'] },
	// Exact: the kelvin is defined by it.
	{ symbol: 'k', name: 'Boltzmann constant', value: 1.380649e-23, unit: 'J/K', symbols: ['kB', 'k_B'], names: ['boltzmann', 'boltzmann constant'] },
	// Exact: the mole is defined by it.
	{ symbol: 'NA', name: 'Avogadro constant', value: 6.02214076e23, unit: 'mol^-1', symbols: ['N_A'], names: ['avogadro', 'avogadro constant', "avogadro's number"] },
	// N_A·k, as CODATA lists it.
	{ symbol: 'R', name: 'molar gas constant', value: 8.314462618, unit: 'J/(mol·K)', symbols: [], names: ['gas constant', 'molar gas constant'] },
	// N_A·e, as CODATA lists it.
	{ symbol: 'F', name: 'Faraday constant', value: 96485.33212, unit: 'A·s/mol', symbols: [], names: ['faraday', 'faraday constant'] },
	// Measured: relative standard uncertainty 2.2 × 10⁻⁵.
	{ symbol: 'G', name: 'Newtonian constant of gravitation', value: 6.6743e-11, unit: 'm^3/(kg·s^2)', symbols: [], names: ['gravitational constant', 'gravitation'] },
	// Exact by convention (3rd CGPM, 1901).
	{ symbol: 'g', name: 'standard acceleration of gravity', value: 9.80665, unit: 'm/s^2', symbols: ['gn', 'g_n'], names: ['standard gravity'] },
	// The masses, ε₀, μ₀, R∞, a₀ and α are measured: each is CODATA 2018's value as listed, to its digits.
	{ symbol: 'me', name: 'electron mass', value: 9.1093837015e-31, unit: 'kg', symbols: ['m_e'], names: ['electron mass'] },
	{ symbol: 'mp', name: 'proton mass', value: 1.67262192369e-27, unit: 'kg', symbols: ['m_p'], names: ['proton mass'] },
	{ symbol: 'mn', name: 'neutron mass', value: 1.67492749804e-27, unit: 'kg', symbols: ['m_n'], names: ['neutron mass'] },
	{ symbol: 'u', name: 'atomic mass constant', value: 1.6605390666e-27, unit: 'kg', symbols: ['m_u'], names: ['atomic mass constant', 'dalton'] },
	{
		symbol: 'eps0',
		name: 'vacuum electric permittivity',
		value: 8.8541878128e-12,
		unit: 'A^2·s^4/(kg·m^3)',
		symbols: ['ε0', 'ε₀'],
		names: ['vacuum permittivity', 'electric constant']
	},
	{ symbol: 'mu0', name: 'vacuum magnetic permeability', value: 1.25663706212e-6, unit: 'N/A^2', symbols: ['μ0', 'μ₀'], names: ['vacuum permeability', 'magnetic constant'] },
	// Worked out from exact constants, as CODATA lists it.
	{ symbol: 'sigma', name: 'Stefan–Boltzmann constant', value: 5.670374419e-8, unit: 'W/(m^2·K^4)', symbols: ['σ'], names: ['stefan-boltzmann', 'stefan-boltzmann constant'] },
	{ symbol: 'Rinf', name: 'Rydberg constant', value: 10973731.56816, unit: 'm^-1', symbols: ['R_∞'], names: ['rydberg', 'rydberg constant'] },
	{ symbol: 'a0', name: 'Bohr radius', value: 5.29177210903e-11, unit: 'm', symbols: ['a₀'], names: ['bohr radius'] },
	{ symbol: 'alpha', name: 'fine-structure constant', value: 7.2973525693e-3, unit: '', symbols: ['α'], names: ['fine-structure constant', 'fine structure constant'] },
	// Wien wavelength displacement law constant, worked out from exact constants.
	{ symbol: 'b', name: 'Wien wavelength displacement constant', value: 2.897771955e-3, unit: 'm·K', symbols: [], names: ['wien', 'wien constant'] }
]

/**
 * The constants by every way of naming them: symbols as written (case matters: `g` is gravity, `G`
 * gravitation), and names in lower case with single spaces.
 * @throws Error when two constants share a symbol or a name (a bug: one would hide the other)
 */
function namesOf(): { symbols: Map<string, PhysicalConstant>; names: Map<string, PhysicalConstant> } {
	const symbols = new Map<string, PhysicalConstant>()
	const names = new Map<string, PhysicalConstant>()
	const add = (map: Map<string, PhysicalConstant>, key: string, constant: PhysicalConstant) => {
		if (map.has(key)) throw new Error(`Physical constant ${key} is named twice`)
		map.set(key, constant)
	}
	for (const constant of physicalConstants) {
		for (const symbol of [constant.symbol, ...constant.symbols]) add(symbols, symbol, constant)
		for (const name of new Set([constant.name.toLowerCase(), ...constant.names])) add(names, normalName(name), constant)
	}
	return { symbols, names }
}

/** A name as the table keeps it: lower case, single spaces, trimmed. */
const normalName = (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ')

const lookup = namesOf()

/**
 * The constant a name stands for: a symbol as written, else a name in any case and spacing; undefined for
 * none.
 * @example physicalConstant('c')?.value // 299792458
 * @example physicalConstant('Speed of Light')?.unit // 'm/s'
 */
export function physicalConstant(name: string): PhysicalConstant | undefined {
	return lookup.symbols.get(name.trim()) ?? lookup.names.get(normalName(name))
}

/** A constant's value: a quantity in its unit, or a plain number when it has none. */
export function constantValue(constant: PhysicalConstant): Value {
	return constant.unit ? quantity(constant.value, constant.unit) : constant.value
}

/** CONST: a physical constant by name. */
export const constantFunctions: FunctionDefinition[] = [
	define('Engineering', 'CONST(name)', 'Returns a physical constant with its unit (CODATA 2018), by symbol or name: "c", "G", "h", "NA", "speed of light".', ([arg]) => {
		const name = toScalar(arg)
		if (typeof name !== 'string') return err('#VALUE!', 'CONST takes a constant’s symbol or name as text, as in CONST("c").')
		const constant = physicalConstant(name)
		if (constant) return constantValue(constant)
		return err('#VALUE!', `No constant called "${name}". Symbols: ${physicalConstants.map((known) => known.symbol).join(', ')}.`)
	})
]
