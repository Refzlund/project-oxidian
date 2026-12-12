/*
	──────────────────────────────
	        Dimensions
	──────────────────────────────
	What a unit measures, as powers of the base quantities: a speed is length¹·time⁻¹. Two units convert
	into each other exactly when their dimensions are equal.

	→ NOTE: angle, information and money are base quantities of their own here (SI calls angles
	  dimensionless). So `30° + 1` is an error rather than 30° plus a radian, `1 GiB in s` is refused, and
	  two currencies convert only through the day's rates.
	→ NOTE: `amount` (the mole) came last, with the physical constants (Avogadro's number is per mole): a
	  dimension is only ever built from this list, never saved, so appending to it changes no saved value.
*/

/** The base quantities, in the order a dimension lists their powers. */
export const baseQuantities = ['length', 'mass', 'time', 'temperature', 'current', 'angle', 'information', 'money', 'amount'] as const

/** One base quantity. */
export type BaseQuantity = (typeof baseQuantities)[number]

/** The power of each base quantity, in `baseQuantities` order; all zero is a plain number. */
export type Dimension = readonly number[]

/** A plain number's dimension. */
export const dimensionless: Dimension = baseQuantities.map(() => 0)

/** The dimension of one base quantity to the first power. */
export function baseDimension(quantity: BaseQuantity): Dimension {
	return baseQuantities.map((name) => (name === quantity ? 1 : 0))
}

/**
 * A dimension built from powers of the base quantities.
 * @example dimensionOf({ length: 1, time: -2 }) // an acceleration
 */
export function dimensionOf(powers: Partial<Record<BaseQuantity, number>>): Dimension {
	return baseQuantities.map((name) => powers[name] ?? 0)
}

/** The product of two dimensions raised to powers: `a^m · b^n`. */
export function combine(a: Dimension, m: number, b: Dimension, n: number): Dimension {
	return a.map((power, i) => power * m + b[i] * n)
}

/** Whether two dimensions are the same. */
export const sameDimension = (a: Dimension, b: Dimension): boolean => a.every((power, i) => power === b[i])

/** Whether a dimension is a plain number's. */
export const isDimensionless = (dimension: Dimension): boolean => dimension.every((power) => power === 0)

/** The base quantity a dimension is exactly the first power of, or null (a speed, an area, a plain number). */
export function singleBase(dimension: Dimension): BaseQuantity | null {
	let found: BaseQuantity | null = null
	for (let i = 0; i < dimension.length; i++) {
		if (dimension[i] === 0) continue
		if (dimension[i] !== 1 || found) return null
		found = baseQuantities[i]
	}
	return found
}

/** Names for the dimensions people meet, for messages: "a length", "a speed". */
const kindNames: [Dimension, string][] = [
	[dimensionOf({ length: 1 }), 'a length'],
	[dimensionOf({ mass: 1 }), 'a mass'],
	[dimensionOf({ time: 1 }), 'a time'],
	[dimensionOf({ temperature: 1 }), 'a temperature'],
	[dimensionOf({ current: 1 }), 'a current'],
	[dimensionOf({ angle: 1 }), 'an angle'],
	[dimensionOf({ information: 1 }), 'an amount of data'],
	[dimensionOf({ money: 1 }), 'an amount of money'],
	[dimensionOf({ amount: 1 }), 'an amount of substance'],
	[dimensionOf({ length: 2 }), 'an area'],
	[dimensionOf({ length: 3 }), 'a volume'],
	[dimensionOf({ length: 1, time: -1 }), 'a speed'],
	[dimensionOf({ length: 1, time: -2 }), 'an acceleration'],
	[dimensionOf({ mass: 1, length: 1, time: -2 }), 'a force'],
	[dimensionOf({ mass: 1, length: 2, time: -2 }), 'an energy'],
	[dimensionOf({ mass: 1, length: 2, time: -3 }), 'a power'],
	[dimensionOf({ mass: 1, length: -1, time: -2 }), 'a pressure'],
	[dimensionOf({ time: -1 }), 'a frequency'],
	[dimensionOf({ information: 1, time: -1 }), 'a data rate'],
	[dimensionOf({ mass: 1, length: -3 }), 'a density']
]

/** What a dimension measures, for messages ("a length"); null when it has no everyday name. */
export function dimensionName(dimension: Dimension): string | null {
	return kindNames.find(([known]) => sameDimension(known, dimension))?.[1] ?? null
}
