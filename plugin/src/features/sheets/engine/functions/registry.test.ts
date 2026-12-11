import { describe, expect, test } from 'bun:test'
import { functionDefinitions, functionsStartingWith } from './registry'

/** The functions "Formulas in spreadsheets" asked for first. */
const required = `SUM SUMIF SUMIFS SUMPRODUCT AVERAGE AVERAGEIF AVERAGEIFS COUNT COUNTA COUNTBLANK COUNTIF COUNTIFS MIN MAX MINIFS MAXIFS MEDIAN MODE
STDEV STDEVP VAR VARP PRODUCT ROUND ROUNDUP ROUNDDOWN INT TRUNC MOD ABS POWER SQRT EXP LN LOG LOG10 PI RAND RANDBETWEEN CEILING FLOOR SIGN IF IFS
IFERROR IFNA AND OR NOT XOR SWITCH CHOOSE ISBLANK ISNUMBER ISTEXT ISERROR ISNA ISLOGICAL CONCAT CONCATENATE TEXTJOIN LEFT RIGHT MID LEN LOWER
UPPER PROPER TRIM SUBSTITUTE REPLACE FIND SEARCH TEXT VALUE REPT SPLIT DATE TIME TODAY NOW YEAR MONTH DAY HOUR MINUTE SECOND WEEKDAY WEEKNUM
EDATE EOMONTH DATEDIF DAYS NETWORKDAYS VLOOKUP HLOOKUP XLOOKUP INDEX MATCH XMATCH LOOKUP ROW COLUMN ROWS COLUMNS UNIQUE SORT FILTER TRANSPOSE
SEQUENCE PMT FV PV NPV IRR RATE`.split(/\s+/)

/** The second batch: more of Google Sheets' statistical, math, text, reference, array and info functions. */
const secondBatch = `LARGE SMALL RANK RANK.EQ RANK.AVG PERCENTILE PERCENTILE.INC PERCENTILE.EXC QUARTILE PERCENTRANK COUNTUNIQUE AVERAGEA MAXA
MINA SUMSQ CORREL SLOPE INTERCEPT FORECAST FORECAST.LINEAR GEOMEAN HARMEAN QUOTIENT GCD LCM FACT COMBIN DEGREES RADIANS SIN COS TAN ASIN
ACOS ATAN ATAN2 MROUND EVEN ODD ISEVEN ISODD CHAR CODE EXACT FIXED JOIN REGEXMATCH REGEXEXTRACT REGEXREPLACE T N OFFSET INDIRECT ADDRESS
ARRAYFORMULA FLATTEN CHOOSECOLS CHOOSEROWS HSTACK VSTACK ISREF ISFORMULA TYPE ERROR.TYPE NA`.split(/\s+/)

describe('function registry', () => {
	test('has every required function, each with a signature, description and category', () => {
		const missing = [...required, ...secondBatch].filter((name) => !functionDefinitions.has(name))
		expect(missing).toEqual([])
		for (const definition of functionDefinitions.values()) {
			expect(definition.signature.startsWith(`${definition.name}(`)).toBe(true)
			expect(definition.description.length).toBeGreaterThan(10)
			expect(definition.minArgs).toBeLessThanOrEqual(definition.maxArgs)
		}
	})

	test('only OFFSET and INDIRECT resolve references while calculating', () => {
		const dynamic = [...functionDefinitions.values()].filter((definition) => definition.dynamicReference).map((definition) => definition.name)
		expect(dynamic.sort()).toEqual(['INDIRECT', 'OFFSET'])
	})

	test('the argument count comes from the signature', () => {
		const count = (name: string) => {
			const definition = functionDefinitions.get(name)
			return definition && [definition.minArgs, definition.maxArgs]
		}
		expect(count('PI')).toEqual([0, 0])
		expect(count('ROUND')).toEqual([1, 2])
		expect(count('SUM')).toEqual([1, Number.POSITIVE_INFINITY])
		expect(count('IFS')).toEqual([2, Number.POSITIVE_INFINITY])
		expect(count('XLOOKUP')).toEqual([3, 6])
		expect(count('SWITCH')).toEqual([3, Number.POSITIVE_INFINITY])
		expect(count('OFFSET')).toEqual([3, 5])
		expect(count('CHOOSECOLS')).toEqual([2, Number.POSITIVE_INFINITY])
	})

	test('autocomplete lists functions by prefix, alphabetically, without case', () => {
		expect(functionsStartingWith('sumi').map((hint) => hint.name)).toEqual(['SUMIF', 'SUMIFS'])
		expect(functionsStartingWith('ROUND')[0]).toEqual({
			name: 'ROUND',
			category: 'Math',
			signature: 'ROUND(value, [places])',
			description: 'Rounds a number to a number of decimal places, halves away from zero.'
		})
		expect(functionsStartingWith('').length).toBe(functionDefinitions.size)
	})
})
