import { describe, expect, test } from 'bun:test'
import { googleSheetsFunctionNames } from './google-sheets-names'
import { functionDefinitions } from './registry'

/**
 * Every function Oxidian defines under a Google Sheets name: each implements that Sheets function, with
 * Sheets' meaning (decision 2 of "One formula language"). The list is written out, not worked out from
 * the registry, so a function added under a Sheets name fails until someone adds it here on purpose.
 */
const implementsSheets = new Set(
	`
	ABS ACOS ACOSH ACOT ACOTH ADDRESS AND ARRAYFORMULA ASIN ASINH ATAN ATAN2 ATANH AVERAGE AVERAGEA AVERAGEIF
	AVERAGEIFS BASE BETA.DIST BETA.INV BETADIST BETAINV BIN2DEC BIN2HEX BIN2OCT BINOM.DIST BINOM.INV BINOMDIST
	CEILING CHAR CHIDIST CHIINV CHISQ.DIST CHISQ.DIST.RT CHISQ.INV CHISQ.INV.RT CHISQ.TEST CHITEST CHOOSE
	CHOOSECOLS CHOOSEROWS CODE COLUMN COLUMNS COMBIN COMPLEX CONCAT CONCATENATE CONFIDENCE CONFIDENCE.NORM CONFIDENCE.T
	CONVERT CORREL COS COSH COT COTH COUNT COUNTA COUNTBLANK COUNTIF COUNTIFS COUNTUNIQUE CRITBINOM CSC CSCH DATE
	DATEDIF DATEVALUE DAY DAYS DEC2BIN DEC2HEX DEC2OCT DECIMAL DEGREES EDATE EOMONTH ERF ERF.PRECISE ERFC
	ERFC.PRECISE ERROR.TYPE EVEN EXACT EXP EXPON.DIST EXPONDIST F.DIST F.DIST.RT F.INV F.INV.RT F.TEST FACT FALSE
	FDIST FILTER FIND FINV FIXED FLATTEN FLOOR FORECAST FORECAST.LINEAR FTEST FV GAMMA GAMMA.DIST GAMMA.INV
	GAMMADIST GAMMAINV GAMMALN GAMMALN.PRECISE GCD GEOMEAN GROWTH HARMEAN HEX2BIN HEX2DEC HEX2OCT HLOOKUP HOUR
	HSTACK HYPGEOM.DIST HYPGEOMDIST IF IFERROR IFNA IFS IMABS IMAGINARY IMARGUMENT IMCONJUGATE IMCOS IMCOSH IMCOT IMCOTH
	IMCSC IMCSCH IMDIV IMEXP IMLN IMLOG IMLOG10 IMLOG2 IMPOWER IMPRODUCT IMREAL IMSEC IMSECH IMSIN IMSINH IMSQRT IMSUB IMSUM
	IMTAN IMTANH INDEX INDIRECT INT INTERCEPT IRR ISBLANK ISERR ISERROR
	ISEVEN ISFORMULA ISLOGICAL ISNA ISNUMBER ISODD ISREF ISTEXT JOIN LARGE LCM LEFT LEN LINEST LN LOG LOG10 LOGEST
	LOGINV LOGNORM.DIST LOGNORM.INV LOGNORMDIST LOOKUP LOWER MATCH MAX MAXA MAXIFS MDETERM MEDIAN MID MIN MINA
	MINIFS MINUTE MINVERSE MMULT MOD MODE MONTH MROUND MUNIT N NA NEGBINOM.DIST NEGBINOMDIST NETWORKDAYS NORM.DIST
	NORM.INV NORM.S.DIST NORM.S.INV NORMDIST NORMINV NORMSDIST NORMSINV NOT NOW NPV OCT2BIN OCT2DEC OCT2HEX ODD
	OFFSET OR PERCENTILE PERCENTILE.EXC PERCENTILE.INC PERCENTRANK PI PMT POISSON POISSON.DIST POWER PRODUCT
	PROPER PV QUARTILE QUOTIENT RADIANS RAND RANDBETWEEN RANK RANK.AVG RANK.EQ RATE REGEXEXTRACT REGEXMATCH
	REGEXREPLACE REPLACE REPT RIGHT ROUND ROUNDDOWN ROUNDUP ROW ROWS SEARCH SEC SECH SECOND SEQUENCE SIGN SIN SINH
	SLOPE SMALL SORT SPLIT SQRT STANDARDIZE STDEV STDEVP SUBSTITUTE SUM SUMIF SUMIFS SUMPRODUCT SUMSQ SWITCH T
	T.DIST T.DIST.2T T.DIST.RT T.INV T.INV.2T T.TEST TAN TANH TDIST TEXT TEXTJOIN TIME TINV TODAY TRANSPOSE TREND
	TRIM TRUE TRUNC TTEST TYPE UNIQUE UPPER VALUE VAR VARP VLOOKUP VSTACK WEEKDAY WEEKNUM WEIBULL WEIBULL.DIST
	XLOOKUP XMATCH XOR YEAR Z.TEST ZTEST
`.split(/\s+/).filter(Boolean)
)

/**
 * The names that take a Google Sheets function's name without implementing it: Sheets' names not on the
 * list of Sheets functions Oxidian implements.
 */
function takenSheetsNames(names: Iterable<string>): string[] {
	return [...names].filter((name) => googleSheetsFunctionNames.has(name) && !implementsSheets.has(name))
}

describe('function names against Google Sheets', () => {
	test('a function under a Sheets name implements that Sheets function; any other takes a name Sheets lacks', () => {
		expect(takenSheetsNames(functionDefinitions.keys())).toEqual([])
	})

	test('the implementations listed are Sheets functions that exist here', () => {
		expect([...implementsSheets].filter((name) => !googleSheetsFunctionNames.has(name))).toEqual([])
		expect([...implementsSheets].filter((name) => !functionDefinitions.has(name))).toEqual([])
	})

	test('a new function taking a Sheets name fails; one with a name of its own passes', () => {
		expect(takenSheetsNames([...functionDefinitions.keys(), 'SUBS', 'EXACTLY', 'IMAGE'])).toEqual(['IMAGE'])
		expect(takenSheetsNames(['SIMPLIFY', 'EXPAND', 'FACTOR', 'SOLVE', 'INTEGRAL', 'LIMIT', 'TAYLOR', 'SUMOF', 'PRODUCTOF', 'D'])).toEqual([])
	})

	test('the list is Google\'s whole list, not a sample', () => {
		expect(googleSheetsFunctionNames.size).toBe(517)
		for (const name of ['SUBSTITUTE', 'EXACT', 'LAMBDA', 'XMATCH', 'IMSQRT', 'MMULT', 'CONVERT']) expect(googleSheetsFunctionNames.has(name)).toBe(true)
	})
})
