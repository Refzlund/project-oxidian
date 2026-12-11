/*
	Special, engineering, trigonometric, number-base and CONVERT functions against Google Sheets'
	answers. Sources, per row comment: "Sheets" is the function's Google Sheets help page; "task" is
	a value the task named; "Excel" is Microsoft's help page (for Excel-only functions); "mpmath"
	is mpmath at 30 digits, where neither publishes one. Rows marked "formula.js:" would fail on
	formula.js 4.6.1's answer, which these functions replace (see `special-math.ts`).
*/

import { describe, expect, test } from 'bun:test'
import { functionDefinitions } from './registry'
import { error, near, table } from './answers-table'

table('error function', [
	['=ERF(1)', 0.8427007929], // task, Sheets
	['=ERF(-2.3, -0.7)', 0.3210556296], // Sheets; formula.js: -0.9988568234 (ignores the upper bound)
	['=ERF.PRECISE(1)', 0.8427007929],
	['=ERF.PRECISE(0, 1)', 0.8427007929],
	['=ERF(0.745)', near(0.7079289200957377, 1e-14)], // mpmath
	['=ERFC(1)', near(0.15729920705028513, 1e-14)], // mpmath
	['=ERFC(2)', near(0.004677734981047266, 1e-13)], // mpmath
	['=ERFC(5)', near(1.537459794428035e-12, 1e-12)], // mpmath; formula.js: 1.5374368e-12
	['=ERFC(10)', near(2.0884875837625446e-45, 1e-12)], // mpmath; formula.js: 0
	['=ERFC(-1)', near(1.8427007929497148, 1e-14)], // mpmath
	['=ERFC.PRECISE(1)', near(0.15729920705028513, 1e-14)],
	['=ERF("a")', error('#VALUE!')], // Sheets
	['=ERF()', error('#N/A')],
	['=ERF(1, 2, 3)', error('#N/A')]
])

table('gamma and beta', [
	['=GAMMA(5)', 24], // task
	['=GAMMA(3)', 2], // Sheets
	['=GAMMA(4.5)', 11.6317284], // Sheets (9 digits)
	['=GAMMA(4.5)', near(11.631728396567448, 1e-13)], // mpmath; formula.js: 11.631728429
	['=GAMMA(-1.5)', near(2.3632718012073547, 1e-13)], // mpmath
	['=GAMMA(0.5)', near(1.772453850905516, 1e-14)], // mpmath (√π)
	['=GAMMA(0)', error('#NUM!')],
	['=GAMMA(-2)', error('#NUM!')],
	['=GAMMA(172)', error('#NUM!')],
	['=GAMMA(A1:A3)', [[1], [1], [2]], { A1: '1', A2: '2', A3: '3' }], // Sheets: works per cell
	['=GAMMALN(4)', near(1.791759469228055, 1e-14)], // mpmath (ln 6)
	['=GAMMALN.PRECISE(4)', near(1.791759469228055, 1e-14)],
	['=GAMMALN(0)', error('#NUM!')], // Sheets: must be positive
	['=GAMMALN(-1)', error('#NUM!')],
	['=BETA(2.5, 3.5)', near(0.03681553890925539, 1e-13)], // mpmath
	['=BETA(-0.5, 2)', near(-4, 1e-13)], // mpmath
	['=BETA(0, 2)', error('#NUM!')]
])

table('zeta', [
	['=ZETA(2)', near(Math.PI ** 2 / 6, 1e-14)],
	['=ZETA(3)', near(1.2020569031595942, 1e-14)], // mpmath
	['=ZETA(0.5)', near(-1.4603545088095868, 1e-14)], // mpmath
	['=ZETA(0)', -0.5],
	['=ZETA(-1)', near(-1 / 12, 1e-13)],
	['=ZETA(1E-12)', near(-0.50000000000091894, 1e-14)], // mpmath; reflection through ζ(1 − s) gave −0.500011
	['=ZETA(-199)', near(1.8235386322595677e213, 1e-12)], // mpmath; Γ(200) alone overflows
	['=ZETA(-2)', 0],
	['=ZETA(1)', error('#NUM!')]
])

table('Bessel functions (Excel)', [
	['=BESSELJ(1.9, 2)', near(0.329925829, 5e-9)], // Excel (9 digits)
	['=BESSELY(2.5, 1)', near(0.145918138, 5e-9)], // Excel (9 digits)
	['=BESSELI(1.5, 1)', near(0.981666428, 5e-9)], // Excel (9 digits)
	['=BESSELK(1.5, 1)', near(0.277387804, 5e-9)], // Excel (9 digits)
	['=BESSELJ(1.9, 2.9)', near(0.329925829, 5e-9)], // the order is truncated
	['=BESSELJ(1.9, -1)', error('#NUM!')],
	['=BESSELY(0, 1)', error('#NUM!')],
	['=BESSELK(-1, 1)', error('#NUM!')]
])

table('reciprocal and hyperbolic trigonometry', [
	['=SEC(1)', 1.850815718], // Sheets
	['=SEC(4)', -1.529885656], // Sheets
	['=SEC(0)', 1], // Sheets
	['=CSC(1)', 1.188395106], // Sheets
	['=CSC(4)', -1.321348709], // Sheets
	['=CSC(0)', error('#DIV/0!')], // Sheets
	['=COT(1)', 0.6420926159], // Sheets
	['=COT(-1)', -0.6420926159], // Sheets
	['=COT(0)', error('#DIV/0!')], // Sheets
	['=ACOT(4)', 0.2449786631], // Sheets
	['=ACOT(-4)', -0.2449786631], // Sheets (not Excel's 2.8966)
	['=ACOT(0)', 1.570796327], // Sheets
	['=SINH(1)', near(1.1752011936438014, 1e-14)],
	['=COSH(1)', near(1.5430806348152437, 1e-14)],
	['=TANH(1)', near(0.7615941559557649, 1e-14)],
	['=SECH(1)', 0.6480542737], // Sheets
	['=SECH(4)', 0.03661899347], // Sheets
	['=CSCH(1)', 0.8509181282], // Sheets
	['=CSCH(0)', error('#DIV/0!')], // Sheets
	['=COTH(4)', 1.00067115], // Sheets
	['=COTH(0)', error('#DIV/0!')], // Sheets
	['=ASINH(0.9)', near(0.8088669356527824, 1e-14)],
	['=ACOSH(2)', near(1.3169578969248168, 1e-14)],
	['=ACOSH(0.5)', error('#NUM!')], // Sheets: must be at least 1
	['=ATANH(0.9)', near(1.4722194895832204, 1e-14)],
	['=ATANH(1)', error('#NUM!')], // Sheets: -1 to 1 exclusive
	['=ACOTH(4)', 0.2554128119], // Sheets
	['=ACOTH(-4)', -0.2554128119], // Sheets
	['=ACOTH(10)', 0.1003353477], // Sheets
	['=ACOTH(0.5)', error('#NUM!')], // Sheets
	['=SINH(1000)', error('#NUM!')],
	['=SINH("x")', error('#VALUE!')],
	['=SINH({0,1})', [[0, near(1.1752011936438014, 1e-14)]]]
])

table('number bases', [
	['=BASE(255, 16)', 'FF'], // task, Sheets
	['=BASE(21, 2)', '10101'], // Sheets
	['=BASE(4095, 16, 6)', '000FFF'], // Sheets
	['=BASE(7.9, 2)', '111'], // Sheets: truncated
	['=BASE(-1, 2)', error('#NUM!')],
	['=BASE(10, 37)', error('#NUM!')],
	['=BASE(10, 1)', error('#NUM!')],
	['=DECIMAL(101, 2)', 5], // Sheets
	['=DECIMAL("FF", 16)', 255],
	['=DECIMAL("ff", 16)', 255],
	['=DECIMAL("zap", 36)', 45745],
	['=DECIMAL("12", 2)', error('#NUM!')],
	['=DECIMAL("1", 40)', error('#NUM!')],
	['=DECIMAL(REPT("Z", 255), 36)', error('#NUM!')], // beyond a double: not Infinity
	['=BIN2DEC(101)', 5], // Sheets: a number reads as its digits
	['=BIN2DEC("100")', 4], // Sheets
	['=BIN2DEC("1111111111")', -1], // two's complement
	['=BIN2DEC("1000000000")', -512],
	['=BIN2DEC("12")', error('#NUM!')], // Sheets
	['=BIN2DEC("11111111111")', error('#NUM!')], // more than 10 digits
	['=BIN2OCT(11111)', '37'], // Sheets
	['=BIN2OCT("11111", 8)', '00000037'],
	['=BIN2HEX(11111)', '1F'], // Sheets
	['=BIN2HEX("11111", 8)', '0000001F'], // Sheets
	['=BIN2HEX("1111111111", 3)', 'FFFFFFFFFF'], // significant digits ignored for negatives
	['=BIN2HEX("11111", 1)', error('#NUM!')], // Sheets: too few digits
	['=DEC2BIN(199)', '11000111'], // Sheets
	['=DEC2BIN("100", 8)', '01100100'],
	['=DEC2BIN(-1)', '1111111111'],
	['=DEC2BIN(512)', error('#NUM!')], // Sheets: at most 511
	['=DEC2BIN(-513)', error('#NUM!')],
	['=DEC2HEX(100)', '64'], // Sheets
	['=DEC2HEX(-54)', 'FFFFFFFFCA'], // formula.js: "ffffffffca"
	['=DEC2HEX(549755813887)', '7FFFFFFFFF'], // Sheets: the largest
	['=DEC2OCT(199)', '307'], // Sheets
	['=HEX2BIN(199)', '110011001'], // Sheets
	['=HEX2BIN("f3", 8)', '11110011'],
	['=HEX2BIN("FFFFFFFE00")', '1000000000'], // Sheets: the smallest
	['=HEX2BIN("200")', error('#NUM!')], // above 1FF
	['=HEX2DEC(199)', 409], // Sheets
	['=HEX2DEC("f3")', 243],
	['=HEX2DEC("FFFFFFFFFF")', -1],
	['=HEX2DEC("G")', error('#NUM!')], // Sheets
	['=HEX2OCT(199)', '631'], // Sheets
	['=HEX2OCT("FFFFFFFF00")', '7777777400'],
	['=OCT2BIN(177)', '1111111'], // Sheets
	['=OCT2DEC(177)', 127], // Sheets
	['=OCT2DEC("7777777777")', -1],
	['=OCT2DEC(8)', error('#NUM!')], // Sheets
	['=OCT2HEX(177)', '7F'], // Sheets
	['=DEC2BIN({1,2,3})', [['1', '10', '11']]]
])

table('CONVERT', [
	['=CONVERT(1, "in", "cm")', 2.54], // task
	['=CONVERT(5.1, "g", "kg")', 0.0051], // Sheets sample
	['=CONVERT(32, "C", "F")', 89.6], // Sheets sample; formula.js: #N/A (reads "C" as coulomb)
	['=CONVERT(35.7, "in^2", "m^2")', 0.023032212], // Sheets sample (35.7 × 0.00064516)
	['=CONVERT(68, "F", "C")', 20], // Excel
	['=CONVERT(-47.2, "F", "C")', -44], // through kelvin it came out -43.9999999999999
	['=CONVERT(1, "mK", "K")', 0.001], // through Celsius it came out 0.000999999999976353
	['=CONVERT(491.67, "Rank", "K")', 273.15],
	['=CONVERT(1E308, "km", "mm")', error('#NUM!')], // not Infinity
	['=CONVERT(100, "F", "C")', near(37.7777777777778, 1e-13)],
	['=CONVERT(0, "C", "K")', 273.15],
	['=CONVERT(10, "Reau", "C")', 12.5],
	['=CONVERT(491.67, "Rank", "F")', 32],
	['=CONVERT(1, "eV", "J")', 1.602176634e-19], // formula.js: 1.60217656514141
	['=CONVERT(1, "pica", "in")', near(1 / 6, 1e-14)], // formula.js: 1/72 (pica and Pica swapped)
	['=CONVERT(1, "Picapt", "in")', near(1 / 72, 1e-14)],
	['=CONVERT(1, "mi", "km")', 1.609344],
	['=CONVERT(1, "lbm", "kg")', 0.45359237],
	['=CONVERT(1, "gal", "l")', 3.785411784],
	['=CONVERT(1, "ft^3", "l")', 28.316846592],
	['=CONVERT(1, "ft3", "in3")', 1728],
	['=CONVERT(1, "km^2", "ha")', 100],
	['=CONVERT(1, "hr", "sec")', 3600],
	['=CONVERT(1, "day", "min")', 1440],
	['=CONVERT(1, "atm", "Pa")', 101325],
	['=CONVERT(1, "atm", "mmHg")', near(760.002100178515, 1e-12)], // Excel
	['=CONVERT(1, "kn", "m/s")', near(0.514444444444444, 1e-13)],
	['=CONVERT(100, "km/hr", "mph")', near(62.1371192237334, 1e-13)],
	['=CONVERT(1, "byte", "bit")', 8],
	['=CONVERT(1, "Kibyte", "byte")', 1024],
	['=CONVERT(1, "kcal", "J")', 4186.8],
	['=CONVERT(1, "HP", "W")', near(745.69987158227, 1e-13)],
	['=CONVERT(1, "T", "ga")', 10000],
	['=CONVERT(1, "uk_gal", "gal")', near(1.20094992550485, 1e-13)],
	['=CONVERT(13.2, "ft", "C")', error('#N/A')], // Sheets: different categories
	['=CONVERT(1, "ft", "m^2")', error('#N/A')],
	['=CONVERT(1, "xyz", "m")', error('#N/A')],
	['=CONVERT(1, "IN", "cm")', error('#N/A')], // unit codes are case-sensitive
	['=CONVERT("a", "in", "cm")', error('#VALUE!')],
	['=CONVERT({1,2}, "in", "cm")', [[2.54, 5.08]]]
])

describe('registered names', () => {
	test('every special, engineering and trigonometry function asked for is registered', () => {
		const names = `ERF ERFC ERF.PRECISE ERFC.PRECISE GAMMA GAMMALN GAMMALN.PRECISE BETA ZETA BESSELJ BESSELY BESSELI BESSELK SINH COSH TANH
			ASINH ACOSH ATANH SEC CSC COT SECH CSCH COTH ACOT ACOTH BASE DECIMAL BIN2DEC BIN2HEX BIN2OCT DEC2BIN DEC2HEX DEC2OCT HEX2BIN
			HEX2DEC HEX2OCT OCT2BIN OCT2DEC OCT2HEX CONVERT`.split(/\s+/)
		expect(names.filter((name) => !functionDefinitions.has(name))).toEqual([])
	})
})
