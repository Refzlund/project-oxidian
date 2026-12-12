/*
	──────────────────────────────
	         The unit table
	──────────────────────────────
	Every unit note maths reads, with its size in base units (metre, kilogram, second, kelvin, ampere,
	radian, bit, euro, mole), the prefixes it takes, and the names it is read by. At least the Windows
	Calculator converter's lists ([[Unit conversions]]), plus what those need (newtons for `kg * m/s^2`).

	The names are one map, built once (`names.ts`): every symbol, alias and full name, with every
	prefix the unit takes (`km`, `kilometres`, `GiB`). A name is matched exactly; a name matched only
	without regard to case (`KB`, `Kg`) is read with a note saying what it was read as (`lookUpName`).

	→ KEY: the name rules of the task note. `in` is the inch only after a number (the tokenizer decides,
	  `note-syntax/units.ts`); `ft kt pt ct` are foot, knot, pint and carat because `t` takes no prefix;
	  `m` is the metre, `min` the minute, `h` the hour; `c` and `G` are prefixes only; `oz` is mass and
	  `fl oz` volume; `ton` must say US or UK; gallons, pints, quarts, cups, fluid ounces and spoons are
	  US unless written `_UK` (Math Q12); `kB` is 1000 bytes and `KiB` 1024; `cal` the thermochemical
	  calorie and `kcal` (or `Cal`) the food calorie; `°` alone an angle, `°C` a temperature.
	→ GOTCHA: a single-letter name is never matched without regard to case (`G`, `T`, `C`, `F` stay
	  unread), and neither are currencies or `in`, so prose like "grade 5 C" or "TRY 5" stays prose.
	→ NOTE: Sheets' CONVERT codes (`lbm`, `uk_gal`, `Nmi`, `cel`…) are aliases here where they mean the
	  same unit, so both vocabularies name the same units; `units.test.ts` lists the few that don't
	  (`C`, `oz`, `h`… mean something else in notes), and CONVERT itself keeps Sheets' meaning for them.
*/

import { baseDimension, dimensionOf, type Dimension } from './dimension'

/** Which prefixes a unit takes. */
export type PrefixSet =
	/** The everyday metric prefixes, deci to peta (`mm`, `kW`, `µs`), never atto (`am` is not attometres). */
	| 'metric'
	/** Data: kilo to yotta and kibi to yobi, never below one (`mB` is no millibyte). */
	| 'data'

/** A temperature unit's kind: a reading on a scale, a difference of degrees, or an absolute scale that is both. */
export type TemperatureKind = 'reading' | 'difference' | 'absolute'

/** One unit. */
export interface UnitDef {
	/** How the unit is written in answers and saved text: `km` is this with a prefix. */
	readonly symbol: string
	/** Its full name, singular, for hovers and messages: `metre`. */
	readonly name: string
	/** What it measures. */
	readonly dimension: Dimension
	/** Base units in one of it (a kilometre is 1000); for a currency, 0: its size comes from the day's rates. */
	readonly factor: number
	/** A temperature scale's reading at 0 °C (°F: 32, K: 273.15); readings convert through it, not through `factor`. */
	readonly zero?: number
	/** A temperature unit's degrees per degree Celsius (°F: 1.8), exact where `1 / factor` isn't. */
	readonly perDegree?: number
	/** For temperatures, whether it is a reading, a difference or an absolute scale. */
	readonly temperature?: TemperatureKind
	/** The prefixes it takes, if any. */
	readonly prefixes?: PrefixSet
	/** Other symbols it is read by (`lbs`, `uk_gal`), taking the same prefixes. */
	readonly aliases?: readonly string[]
	/** Full names, singular and plural (`metre`, `meters`); with a prefix set, `kilometre` etc. too. */
	readonly words?: readonly string[]
	/** Said on hover when this unit was read: `US gallon; write gal_UK for the UK gallon`. */
	readonly note?: string
	/** Written straight after the number, with no space (`30°`, `5′`). */
	readonly closed?: boolean
	/** A currency: its ISO code is the symbol, and its size comes from the rates (`currency.ts`). */
	readonly currency?: boolean
}

/** A prefix: how it is written, its full name, and its size. */
export interface Prefix {
	readonly symbol: string
	readonly name: string
	readonly scale: number
}

/** The metric prefixes, deci to peta; `u` and the Greek `μ` read as `µ`. */
const metricPrefixes: Prefix[] = [
	{ symbol: 'P', name: 'peta', scale: 1e15 },
	{ symbol: 'T', name: 'tera', scale: 1e12 },
	{ symbol: 'G', name: 'giga', scale: 1e9 },
	{ symbol: 'M', name: 'mega', scale: 1e6 },
	{ symbol: 'k', name: 'kilo', scale: 1e3 },
	{ symbol: 'h', name: 'hecto', scale: 1e2 },
	{ symbol: 'da', name: 'deca', scale: 1e1 },
	{ symbol: 'd', name: 'deci', scale: 1e-1 },
	{ symbol: 'c', name: 'centi', scale: 1e-2 },
	{ symbol: 'm', name: 'milli', scale: 1e-3 },
	{ symbol: 'µ', name: 'micro', scale: 1e-6 },
	{ symbol: 'n', name: 'nano', scale: 1e-9 },
	{ symbol: 'p', name: 'pico', scale: 1e-12 },
	{ symbol: 'f', name: 'femto', scale: 1e-15 }
]

/** The data prefixes: kilo to yotta, and kibi to yobi. */
const dataPrefixes: Prefix[] = [
	...[
		['k', 'kilo'],
		['M', 'mega'],
		['G', 'giga'],
		['T', 'tera'],
		['P', 'peta'],
		['E', 'exa'],
		['Z', 'zetta'],
		['Y', 'yotta']
	].map(([symbol, name], i) => ({ symbol, name, scale: 1000 ** (i + 1) })),
	...[
		['Ki', 'kibi'],
		['Mi', 'mebi'],
		['Gi', 'gibi'],
		['Ti', 'tebi'],
		['Pi', 'pebi'],
		['Ei', 'exbi'],
		['Zi', 'zebi'],
		['Yi', 'yobi']
	].map(([symbol, name], i) => ({ symbol, name, scale: 1024 ** (i + 1) }))
]

/** The prefixes of each set. */
export const prefixesOf: Record<PrefixSet, readonly Prefix[]> = { metric: metricPrefixes, data: dataPrefixes }

/** Plurals: a word plus `s`, unless the word already ends in one or is listed. */
function withPlurals(...singular: string[]): string[] {
	const irregular: Record<string, string> = {
		foot: 'feet',
		inch: 'inches',
		hertz: 'hertz',
		celsius: 'celsius',
		fahrenheit: 'fahrenheit',
		'degree Celsius': 'degrees Celsius',
		'degree Fahrenheit': 'degrees Fahrenheit'
	}
	return [...new Set(singular.flatMap((word) => [word, irregular[word] ?? `${word}s`]))]
}

/*
	──────────────────────────────
	          The units
	──────────────────────────────
*/

const length = baseDimension('length')
const mass = baseDimension('mass')
const time = baseDimension('time')
const temperature = baseDimension('temperature')
const angle = baseDimension('angle')
const information = baseDimension('information')
const area = dimensionOf({ length: 2 })
const volume = dimensionOf({ length: 3 })
const speed = dimensionOf({ length: 1, time: -1 })
const force = dimensionOf({ mass: 1, length: 1, time: -2 })
const energy = dimensionOf({ mass: 1, length: 2, time: -2 })
const power = dimensionOf({ mass: 1, length: 2, time: -3 })
const pressure = dimensionOf({ mass: 1, length: -1, time: -2 })

const inch = 0.0254
const pound = 0.45359237
const poundForce = pound * 9.80665
const usGallon = 3.785411784e-3
const ukGallon = 4.54609e-3
const horsepower = 745.69987158227022

/** Every unit except the currencies (`currency.ts` adds those). */
export const units: readonly UnitDef[] = [
	// Length
	{ symbol: 'm', name: 'metre', dimension: length, factor: 1, prefixes: 'metric', words: withPlurals('metre', 'meter') },
	{ symbol: 'Å', name: 'ångström', dimension: length, factor: 1e-10, aliases: ['ang', '\u212B'], words: withPlurals('ångström', 'angstrom') },
	{ symbol: 'in', name: 'inch', dimension: length, factor: inch, aliases: ['″'], words: withPlurals('inch') },
	{ symbol: 'ft', name: 'foot', dimension: length, factor: 12 * inch, aliases: ['′'], words: withPlurals('foot') },
	{ symbol: 'yd', name: 'yard', dimension: length, factor: 36 * inch, words: withPlurals('yard') },
	{ symbol: 'mi', name: 'mile', dimension: length, factor: 1609.344, words: withPlurals('mile') },
	{ symbol: 'nmi', name: 'nautical mile', dimension: length, factor: 1852, aliases: ['Nmi'], words: withPlurals('nautical mile') },
	{ symbol: 'ly', name: 'light-year', dimension: length, factor: 9460730472580800, words: withPlurals('light-year', 'lightyear') },
	{ symbol: 'parsec', name: 'parsec', dimension: length, factor: 30856775814671900, words: withPlurals('parsec') },
	{ symbol: 'ell', name: 'ell', dimension: length, factor: 1.143 },
	{ symbol: 'survey_mi', name: 'US survey mile', dimension: length, factor: 6336000 / 3937 },

	// Mass (the kilogram is a prefixed gram)
	{ symbol: 'g', name: 'gram', dimension: mass, factor: 1e-3, prefixes: 'metric', words: withPlurals('gram', 'gramme') },
	{ symbol: 't', name: 'tonne', dimension: mass, factor: 1000, words: withPlurals('tonne', 'metric ton') },
	{ symbol: 'ct', name: 'carat', dimension: mass, factor: 2e-4, words: withPlurals('carat') },
	{
		symbol: 'oz',
		name: 'ounce',
		dimension: mass,
		factor: 0.028349523125,
		aliases: ['ozm'],
		words: withPlurals('ounce'),
		note: 'oz is the ounce of mass; write fl oz for the fluid ounce'
	},
	{ symbol: 'lb', name: 'pound', dimension: mass, factor: pound, aliases: ['lbs', 'lbm'], words: withPlurals('pound') },
	{ symbol: 'st', name: 'stone', dimension: mass, factor: 6.35029318, words: ['stone', 'stones'] },
	{ symbol: 'grain', name: 'grain', dimension: mass, factor: 6.479891e-5, words: ['grains'] },
	{ symbol: 'ton_US', name: 'US short ton', dimension: mass, factor: 2000 * pound, aliases: ['shton'], words: withPlurals('short ton') },
	{ symbol: 'ton_UK', name: 'UK long ton', dimension: mass, factor: 2240 * pound, aliases: ['LTON', 'uk_ton', 'brton'], words: withPlurals('long ton') },
	{ symbol: 'cwt', name: 'US hundredweight', dimension: mass, factor: 100 * pound, aliases: ['shweight'] },
	{ symbol: 'cwt_UK', name: 'UK hundredweight', dimension: mass, factor: 112 * pound, aliases: ['uk_cwt', 'lcwt', 'hweight'] },

	// Time
	{ symbol: 's', name: 'second', dimension: time, factor: 1, prefixes: 'metric', aliases: ['sec', 'secs'], words: withPlurals('second') },
	{ symbol: 'min', name: 'minute', dimension: time, factor: 60, aliases: ['mins', 'mn'], words: withPlurals('minute') },
	{ symbol: 'h', name: 'hour', dimension: time, factor: 3600, aliases: ['hr', 'hrs'], words: withPlurals('hour') },
	{ symbol: 'd', name: 'day', dimension: time, factor: 86400, words: withPlurals('day') },
	{ symbol: 'wk', name: 'week', dimension: time, factor: 604800, aliases: ['wks'], words: withPlurals('week') },
	{ symbol: 'yr', name: 'year', dimension: time, factor: 31557600, aliases: ['yrs'], words: withPlurals('year'), note: 'a year is 365.25 days, as in Sheets' },

	// Temperature: readings on a scale, differences of degrees (Δ), and the absolute scales
	{
		symbol: 'K',
		name: 'kelvin',
		dimension: temperature,
		factor: 1,
		zero: 273.15,
		perDegree: 1,
		temperature: 'absolute',
		prefixes: 'metric',
		aliases: ['kel', 'ΔK'],
		words: withPlurals('kelvin')
	},
	{
		symbol: '°C',
		name: 'degree Celsius',
		dimension: temperature,
		factor: 1,
		zero: 0,
		perDegree: 1,
		temperature: 'reading',
		aliases: ['℃', 'degC', 'cel'],
		words: withPlurals('celsius', 'degree Celsius')
	},
	{
		symbol: '°F',
		name: 'degree Fahrenheit',
		dimension: temperature,
		factor: 5 / 9,
		zero: 32,
		perDegree: 1.8,
		temperature: 'reading',
		aliases: ['℉', 'degF', 'fah'],
		words: withPlurals('fahrenheit', 'degree Fahrenheit')
	},
	{
		symbol: '°R',
		name: 'degree Rankine',
		dimension: temperature,
		factor: 5 / 9,
		zero: 491.67,
		perDegree: 1.8,
		temperature: 'absolute',
		aliases: ['Rank', 'degR'],
		words: withPlurals('rankine')
	},
	{
		symbol: 'Δ°C',
		name: 'Celsius degree (a difference)',
		dimension: temperature,
		factor: 1,
		perDegree: 1,
		temperature: 'difference',
		aliases: ['ΔC', 'ΔdegC']
	},
	{
		symbol: 'Δ°F',
		name: 'Fahrenheit degree (a difference)',
		dimension: temperature,
		factor: 5 / 9,
		perDegree: 1.8,
		temperature: 'difference',
		aliases: ['ΔF', 'ΔdegF']
	},

	// Electricity and frequency, for the SI-prefixed units people write (`mA`, `kHz`)
	{ symbol: 'A', name: 'ampere', dimension: baseDimension('current'), factor: 1, prefixes: 'metric', words: withPlurals('ampere', 'amp') },
	{
		symbol: 'V',
		name: 'volt',
		dimension: dimensionOf({ mass: 1, length: 2, time: -3, current: -1 }),
		factor: 1,
		prefixes: 'metric',
		words: withPlurals('volt')
	},
	{ symbol: 'Ω', name: 'ohm', dimension: dimensionOf({ mass: 1, length: 2, time: -3, current: -2 }), factor: 1, prefixes: 'metric', words: withPlurals('ohm') },
	{ symbol: 'Hz', name: 'hertz', dimension: dimensionOf({ time: -1 }), factor: 1, prefixes: 'metric', words: withPlurals('hertz') },

	// Amount of substance, for the constants per mole (`CONST("NA")`, `math/functions/constants.ts`)
	{ symbol: 'mol', name: 'mole', dimension: baseDimension('amount'), factor: 1, prefixes: 'metric', words: withPlurals('mole') },

	// Angle
	{ symbol: '°', name: 'degree', dimension: angle, factor: Math.PI / 180, closed: true, aliases: ['deg'], words: withPlurals('degree') },
	{ symbol: 'rad', name: 'radian', dimension: angle, factor: 1, prefixes: 'metric', words: withPlurals('radian') },
	{ symbol: 'grad', name: 'gradian', dimension: angle, factor: Math.PI / 200, aliases: ['gon'], words: withPlurals('gradian') },
	{ symbol: 'arcmin', name: 'minute of arc', dimension: angle, factor: Math.PI / 10800, words: withPlurals('arcminute') },
	{ symbol: 'arcsec', name: 'second of arc', dimension: angle, factor: Math.PI / 648000, words: withPlurals('arcsecond') },

	// Data
	{ symbol: 'bit', name: 'bit', dimension: information, factor: 1, prefixes: 'data', words: ['bits'] },
	{ symbol: 'nibble', name: 'nibble', dimension: information, factor: 4, words: ['nibbles'] },
	{ symbol: 'B', name: 'byte', dimension: information, factor: 8, prefixes: 'data', aliases: ['byte'], words: ['bytes'] },

	// Force
	{ symbol: 'N', name: 'newton', dimension: force, factor: 1, prefixes: 'metric', words: withPlurals('newton') },
	{ symbol: 'lbf', name: 'pound-force', dimension: force, factor: poundForce, words: ['pound-force', 'pounds-force'] },
	{ symbol: 'kgf', name: 'kilogram-force', dimension: force, factor: 9.80665, words: ['kilogram-force', 'kilograms-force'] },
	{ symbol: 'dyn', name: 'dyne', dimension: force, factor: 1e-5, aliases: ['dy'], words: withPlurals('dyne') },

	// Energy
	{ symbol: 'J', name: 'joule', dimension: energy, factor: 1, prefixes: 'metric', words: withPlurals('joule') },
	{
		symbol: 'eV',
		name: 'electronvolt',
		dimension: energy,
		factor: 1.602176634e-19,
		prefixes: 'metric',
		aliases: ['ev'],
		words: withPlurals('electronvolt', 'electron volt')
	},
	{
		symbol: 'cal',
		name: 'calorie',
		dimension: energy,
		factor: 4.184,
		prefixes: 'metric',
		words: withPlurals('calorie'),
		note: 'cal is the thermochemical calorie (4.184 J); food calories are kcal'
	},
	{
		symbol: 'BTU',
		name: 'British thermal unit',
		dimension: energy,
		factor: 1055.05585262,
		aliases: ['btu', 'Btu'],
		words: withPlurals('British thermal unit')
	},
	{ symbol: 'Wh', name: 'watt-hour', dimension: energy, factor: 3600, prefixes: 'metric', aliases: ['wh'], words: withPlurals('watt-hour') },
	{ symbol: 'erg', name: 'erg', dimension: energy, factor: 1e-7, words: ['ergs'] },

	// Power
	{ symbol: 'W', name: 'watt', dimension: power, factor: 1, prefixes: 'metric', aliases: ['w'], words: withPlurals('watt') },
	{
		symbol: 'hp',
		name: 'horsepower (US)',
		dimension: power,
		factor: horsepower,
		aliases: ['HP'],
		words: ['horsepower'],
		note: 'hp is the US (mechanical) horsepower, 745.7 W; PS is the metric one'
	},
	{ symbol: 'PS', name: 'metric horsepower', dimension: power, factor: 735.49875 },

	// Pressure
	{ symbol: 'Pa', name: 'pascal', dimension: pressure, factor: 1, prefixes: 'metric', words: withPlurals('pascal') },
	{ symbol: 'bar', name: 'bar', dimension: pressure, factor: 1e5, prefixes: 'metric', words: ['bars'] },
	{ symbol: 'atm', name: 'atmosphere', dimension: pressure, factor: 101325, words: withPlurals('atmosphere') },
	// The torr's size: 133.322387415 Pa, the conventional value, makes 1 atm 759.9999 mmHg where Windows says 760.
	{ symbol: 'mmHg', name: 'millimetre of mercury', dimension: pressure, factor: 101325 / 760, words: ['millimetres of mercury', 'millimeters of mercury'] },
	{ symbol: 'Torr', name: 'torr', dimension: pressure, factor: 101325 / 760, aliases: ['torr'] },
	{ symbol: 'psi', name: 'pound per square inch', dimension: pressure, factor: poundForce / inch ** 2 },

	// Area (squares of lengths are written `m^2`, `ft²`, `sq ft`)
	{ symbol: 'ha', name: 'hectare', dimension: area, factor: 1e4, words: withPlurals('hectare') },
	{ symbol: 'ac', name: 'acre', dimension: area, factor: 4046.8564224, aliases: ['uk_acre'], words: withPlurals('acre') },

	// Speed (others are quotients: `km/h`, `m/s`, `ft/s`)
	{ symbol: 'mph', name: 'mile per hour', dimension: speed, factor: 0.44704 },
	{ symbol: 'kn', name: 'knot', dimension: speed, factor: 1852 / 3600, aliases: ['kt', 'kts'], words: withPlurals('knot') },
	{ symbol: 'Mach', name: 'Mach', dimension: speed, factor: 340.3, aliases: ['mach'], note: 'Mach 1 is the speed of sound at sea level, 340.3 m/s' },

	// Volume (cubes of lengths are written `m^3`, `cm³`, `cu ft`); US kitchen and liquid units unless `_UK`
	{ symbol: 'L', name: 'litre', dimension: volume, factor: 1e-3, prefixes: 'metric', aliases: ['l', 'lt'], words: withPlurals('litre', 'liter') },
	{
		symbol: 'tsp',
		name: 'US teaspoon',
		dimension: volume,
		factor: usGallon / 768,
		words: withPlurals('teaspoon'),
		note: 'tsp is the US teaspoon; write tsp_UK for the UK one'
	},
	{ symbol: 'tsp_UK', name: 'UK teaspoon', dimension: volume, factor: 5.91938802083e-6 },
	{
		symbol: 'tbsp',
		name: 'US tablespoon',
		dimension: volume,
		factor: usGallon / 256,
		aliases: ['tbs', 'Tbsp'],
		words: withPlurals('tablespoon'),
		note: 'tbsp is the US tablespoon; write tbsp_UK for the UK one'
	},
	{ symbol: 'tbsp_UK', name: 'UK tablespoon', dimension: volume, factor: 17.7581640625e-6 },
	{
		symbol: 'fl oz',
		name: 'US fluid ounce',
		dimension: volume,
		factor: usGallon / 128,
		aliases: ['floz', 'fl_oz'],
		words: withPlurals('fluid ounce'),
		note: 'fl oz is the US fluid ounce; write fl oz_UK for the UK one'
	},
	{ symbol: 'fl oz_UK', name: 'UK fluid ounce', dimension: volume, factor: ukGallon / 160, aliases: ['floz_UK'] },
	{ symbol: 'cup', name: 'US cup', dimension: volume, factor: usGallon / 16, words: ['cups'], note: 'cup is the US cup (236.6 mL); there is no UK cup' },
	{
		symbol: 'pt',
		name: 'US pint',
		dimension: volume,
		factor: usGallon / 8,
		aliases: ['us_pt'],
		words: withPlurals('pint'),
		note: 'pt is the US pint; write pt_UK for the UK one'
	},
	{ symbol: 'pt_UK', name: 'UK pint', dimension: volume, factor: ukGallon / 8, aliases: ['uk_pt'] },
	{
		symbol: 'qt',
		name: 'US quart',
		dimension: volume,
		factor: usGallon / 4,
		words: withPlurals('quart'),
		note: 'qt is the US quart; write qt_UK for the UK one'
	},
	{ symbol: 'qt_UK', name: 'UK quart', dimension: volume, factor: ukGallon / 4, aliases: ['uk_qt'] },
	{
		symbol: 'gal',
		name: 'US gallon',
		dimension: volume,
		factor: usGallon,
		words: withPlurals('gallon'),
		note: 'gal is the US gallon; write gal_UK for the UK one'
	},
	{ symbol: 'gal_UK', name: 'UK gallon', dimension: volume, factor: ukGallon, aliases: ['uk_gal'] }
]

/**
 * Names that stand for a whole unit expression, or for a unit read with a note: an explicit `_US`, the
 * spellings that are a product (`kph`, `cc`), and the food calorie written `Cal`.
 */
export const expressionNames: Readonly<Record<string, { text: string; note?: string }>> = {
	kph: { text: 'km/h' },
	kmh: { text: 'km/h' },
	cc: { text: 'cm^3' },
	micron: { text: 'µm' },
	microns: { text: 'µm' },
	Cal: { text: 'kcal', note: 'Cal was read as kcal, the food calorie; write kcal to be sure' },
	flb: { text: 'ft·lbf' },
	'foot-pound': { text: 'ft·lbf' },
	'foot-pounds': { text: 'ft·lbf' },
	HPh: { text: 'hp·h' },
	hh: { text: 'hp·h' },
	tsp_US: { text: 'tsp' },
	tbsp_US: { text: 'tbsp' },
	'fl oz_US': { text: 'fl oz' },
	floz_US: { text: 'fl oz' },
	cup_US: { text: 'cup' },
	pt_US: { text: 'pt' },
	qt_US: { text: 'qt' },
	gal_US: { text: 'gal' }
}

/** Names that are refused with a reason, because they could mean two units. */
export const ambiguousNames: Readonly<Record<string, string>> = {
	ton: 'ton could be the US short ton or the UK long ton: write ton_US or ton_UK',
	tons: 'tons could be US short tons or UK long tons: write ton_US or ton_UK',
	cup_UK: 'There is no UK cup: write the amount in mL, or cup for the US cup'
}

/** The first words of names with a space in them (`fl oz`, `nautical mile`), so a reader knows to look further. */
export const multiwordStarts: ReadonlySet<string> = new Set([
	'fl',
	'nautical',
	'short',
	'long',
	'metric',
	'fluid',
	'degree',
	'degrees',
	'British',
	'electron',
	'millimetres',
	'millimeters',
	'sq',
	'square',
	'cu',
	'cubic'
])

/** `sq` and `cu` before a length (`sq ft`, `cubic metres`): its square or cube. */
export const powerWords: Readonly<Record<string, number>> = { sq: 2, square: 2, cu: 3, cubic: 3 }
