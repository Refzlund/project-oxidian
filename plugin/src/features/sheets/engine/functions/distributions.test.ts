/*
	Probability distributions against Google Sheets' answers. Sources, per row comment: "Sheets" is
	the function's Google Sheets help page; "task" a value the task named; "Excel" Microsoft's help
	page (whose answers Sheets shares); "mpmath"/"scipy" a reference computed independently where
	neither publishes one. Rows marked "formula.js:" would fail on formula.js 4.6.1's answer, which
	these functions replace (see `special-math.ts`).
*/

import { describe, expect, test } from 'bun:test'
import { functionDefinitions } from './registry'
import { calc } from '../workbook-fixture'
import { error, near, table } from './answers-table'

/** Whether a result is a number within 1e-11 relative of the expected one. */
const mismatchFree = (actual: unknown, expected: number) => typeof actual === 'number' && Math.abs(actual - expected) <= 1e-11 * Math.abs(expected)

table('normal', [
	['=NORM.DIST(1.96, 0, 1, TRUE)', near(0.9750021048517795, 1e-14)], // task: 0.9750021
	['=NORMDIST(1.96, 0, 1, TRUE)', near(0.9750021048517795, 1e-14)],
	['=NORM.DIST(42, 40, 1.5, TRUE)', near(0.908788780274132, 1e-14)], // Excel: 0.9087888
	['=NORM.DIST(2.4, 1, 4, FALSE)', near(0.09381008672923448, 1e-14)], // Sheets sample; scipy
	['=NORM.DIST(-7, 0, 1, TRUE)', near(1.279812543885835e-12, 1e-12)], // mpmath; formula.js: 1.2798096e-12
	['=NORM.DIST(1, 0, 0, TRUE)', error('#NUM!')],
	['=NORM.DIST(1, 0, 1)', error('#N/A')],
	['=NORM.INV(0.75, 1, 4)', near(3.697959000784327, 1e-14)], // Sheets sample; scipy
	['=NORMINV(0.908789, 40, 1.5)', near(42.00000200956616, 1e-12)], // Excel: 42.000002
	['=NORM.INV(0, 0, 1)', error('#NUM!')],
	['=NORM.INV(1, 0, 1)', error('#NUM!')],
	['=NORM.S.DIST(1.333333, TRUE)', near(0.9087887256040952, 1e-14)], // Excel: 0.908788726
	['=NORM.S.DIST(1.333333)', near(0.9087887256040952, 1e-14)], // Sheets: one argument
	['=NORMSDIST(1.333333, FALSE)', near(0.16401014756936721, 1e-13)], // Excel: 0.164010148
	['=NORM.S.INV(0.908789)', near(1.3333346730441076, 1e-13)], // Excel: 1.3333347
	['=NORMSINV(1E-10)', near(-6.361340902404057, 1e-13)], // mpmath; formula.js: -6.3613408995
	['=NORMSINV(1.5)', error('#NUM!')], // Sheets: between 0 and 1
	['=NORM.S.INV(0.5)', 0],
	['=LOGNORM.DIST(4, 3.5, 1.2, TRUE)', near(0.039083555706800464, 1e-13)], // Excel: 0.0390836
	['=LOGNORMDIST(4, 3.5, 1.2)', near(0.039083555706800464, 1e-13)],
	['=LOGNORM.DIST(4, 3.5, 1.2, FALSE)', near(0.017617596681819222, 1e-13)], // Excel: 0.0176176
	['=LOGNORM.DIST(0, 3.5, 1.2, TRUE)', error('#NUM!')],
	['=LOGNORM.INV(0.039084, 3.5, 1.2)', near(4.000025218680635, 1e-13)], // Excel: 4.0000252
	['=LOGINV(0.4, 4, 6)', near(11.94027788548933, 1e-12)], // Sheets sample; mpmath
	['=STANDARDIZE(96, 80, 6.7)', near(2.388059701492537, 1e-14)], // Sheets sample
	['=STANDARDIZE(42, 40, 1.5)', near(1.333333333333333, 1e-14)], // Excel
	['=STANDARDIZE(1, 0, 0)', error('#NUM!')],
	['=NORM.DIST({-1,0,1}, 0, 1, TRUE)', [[near(0.15865525393145707, 1e-14), 0.5, near(0.8413447460685429, 1e-14)]]]
])

table("Student's t", [
	['=T.DIST(1.96, 60, FALSE)', 0.059847906211419], // Sheets
	['=T.DIST(-1.98, 2, FALSE)', 0.06941821226899947], // Sheets
	['=T.DIST(1.96, 60, TRUE)', near(0.972677535131736, 1e-13)], // Sheets; formula.js: #NUM!
	['=T.DIST(-1.98, 2, TRUE)', near(0.09312625192178947, 1e-13)], // Sheets; formula.js: #NUM!
	['=T.DIST(1, 0, TRUE)', error('#NUM!')], // Sheets: degrees of freedom at least 1
	['=T.DIST.RT(1.96, 60)', near(0.027322464868265, 1e-11)], // Sheets; formula.js: 0.0273224650263
	['=T.DIST.RT(-1.98, 2)', near(0.9068737480782105, 1e-13)], // Sheets
	['=T.DIST.2T(1.96, 60)', near(0.054644929736529, 1e-11)], // Sheets; formula.js: 0.0546449300526
	['=T.DIST.2T(1, 2)', near(0.42264973081037, 1e-13)], // Sheets
	['=T.DIST.2T(-1, 2)', error('#NUM!')], // Sheets: x not negative
	['=TDIST(0.5, 1, 2)', near(0.7048327646991336, 1e-13)], // Sheets sample; scipy
	['=TDIST(1.96, 60, 1)', near(0.027322464868265, 1e-11)],
	['=TDIST(1, 2, 3)', error('#NUM!')],
	['=T.INV(0.35, 1)', near(-0.5095254494944288, 1e-13)], // Sheets sample; mpmath (−tan 0.15π)
	['=T.INV(0.05757, 45)', near(-1.6065883170805786, 1e-12)], // Sheets example; scipy; formula.js: -1.6065882967
	['=T.INV(1, 3)', error('#NUM!')], // Sheets: between 0 and 1 exclusive
	['=T.INV(0.5, 0.5)', error('#NUM!')], // Sheets: degrees of freedom at least 1
	['=T.INV.2T(0.35, 1)', near(1.6318516871287897, 1e-13)], // Sheets sample; mpmath (tan 0.325π); formula.js: 1.6318516821
	['=TINV(0.05, 10)', near(2.2281388519862747, 1e-12)], // mpmath; formula.js: 2.2281388425
	['=T.INV.2T(0, 10)', error('#NUM!')],
	['=T.INV(0.75, 2.9)', near(0.8164965809277259, 1e-13)], // degrees of freedom truncated to 2: 1/√1.5
	['=T.DIST(-40, 30, TRUE)', near(6.863022597203181e-28, 1e-12)], // scipy; as 1 − the right tail it was 0
	['=T.DIST(-1.98, 2, TRUE)', near(0.09312625192178947, 1e-13)], // Sheets, through the same branch
	['=T.DIST(5, 1E8, FALSE)', near(1.4867216481779682e-6, 1e-12)], // mpmath; log-gammas lose 1e-16 × df
	['=T.DIST.RT(1E200, 1)', near(3.1830988618379067e-201, 1e-12)], // 1/(π·1E200); t² overflows
	['=T.INV(1E-300, 1)', near(-3.1830988618379067e299, 1e-12)], // −cot(π·1E-300)
	['=T.INV.2T(1E-300, 1)', near(6.3661977236758134e299, 1e-12)],
	['=T.DIST.RT(1.96, 1E9)', near(0.024997895286864796, 1e-11)], // asymptotic series in 1/df; the continued fraction alone gave 0.0249978957
	['=T.DIST.RT(1.96, 1E7)', near(0.024997909012662538, 1e-11)] // asymptotic series in 1/df

])

table('chi-squared', [
	['=CHISQ.DIST(12.3, 5, FALSE)', 0.01223870353], // Sheets
	['=CHISQ.DIST(3.45, 2, TRUE)', near(0.8218269482271017, 1e-13)], // Sheets sample; scipy
	['=CHISQ.DIST(-1, 2, TRUE)', error('#NUM!')], // Sheets: x not negative
	['=CHISQ.DIST(1, 0, TRUE)', error('#NUM!')], // Sheets: at least 1
	['=CHISQ.DIST.RT(80, 2)', near(4.248354255291589e-18, 1e-12)], // mpmath; formula.js: 0 (1 − the cumulative)
	['=CHISQ.DIST.RT(80, 17)', near(3.835191534442207e-10, 1e-12)], // mpmath; formula.js: 3.83519105e-10
	['=CHISQ.DIST.RT(12.3, 5)', 0.03090046464], // Sheets
	['=CHIDIST(12.3, 5)', 0.03090046464], // Sheets; formula.js's own CHIDIST: 0.01224 (the density)
	['=CHISQ.DIST.RT(12.3, 5.9)', 0.03090046464], // degrees of freedom truncated
	['=CHISQ.INV(0.95, 4)', 9.487729037], // Sheets
	['=CHISQ.INV.RT(0.05, 4)', 9.487729037], // Sheets
	['=CHIINV(0.05, 4)', 9.487729037], // Sheets
	['=CHIINV(0, 4)', error('#NUM!')], // Sheets: between 0 and 1 exclusive
	['=CHISQ.INV(0.5, 0)', error('#NUM!')],
	['=CHISQ.DIST(3E7, 3E7, TRUE)', near(0.500034335484637, 1e-12)], // scipy; with log-gammas and a 10000-term cap: 0.49512
	['=CHISQ.DIST(1E8, 1E8, TRUE)', near(0.5000188063194537, 1e-12)], // scipy; before: 0.42136
	['=CHISQ.DIST.RT(1E10+1E5, 1E10)', near(0.2397493287722199, 1e-11)], // scipy
	['=CHISQ.DIST(1E10, 1E10, FALSE)', near(2.8209479176917656e-6, 1e-12)] // mpmath; log-gammas gave 4.8e-6 relative off
])

table('F', [
	['=F.DIST(15.35, 7, 6, TRUE)', near(0.9980694465675399, 1e-12)], // Sheets sample; scipy
	['=F.DIST(15.35, 7, 6, FALSE)', near(0.0003451054686025568, 1e-12)], // Sheets sample; scipy
	['=F.DIST(15.35, 7, 6)', near(0.0003451054686025568, 1e-12)], // Sheets: cumulative is FALSE by default
	['=F.DIST.RT(15.35, 7, 6)', near(0.001930553432460042, 1e-10)], // Sheets sample; scipy
	['=FDIST(15.35, 7, 6)', near(0.001930553432460042, 1e-10)],
	['=F.DIST(-1, 7, 6, TRUE)', error('#NUM!')],
	['=F.DIST(1, 0, 6, TRUE)', error('#NUM!')],
	['=F.DIST(1, 1, 1, TRUE)', near(0.5, 1e-13)], // exact; formula.js: 0.50000001801
	['=F.DIST(0.3, 2, 3, TRUE)', near(0.2392742256872693, 1e-12)], // mpmath; formula.js: 0.23927422716
	['=F.DIST.RT(20, 30, 2)', near(0.04869147880661739, 1e-12)], // mpmath
	['=F.INV(0.95, 4, 5)', 5.192167773], // Sheets
	['=F.INV.RT(0.05, 4, 5)', 5.192167773], // Sheets
	['=FINV(0.05, 4, 5)', 5.192167773],
	['=F.INV(1, 4, 5)', error('#NUM!')],
	['=F.DIST(1, 1E9, 1E9, TRUE)', near(0.5, 1e-10)] // exact by symmetry; before: 0.48147
])

table('gamma, beta, exponential, Weibull, uniform', [
	['=GAMMA.DIST(5, 3.14, 2, FALSE)', 0.1276550316], // Sheets
	['=GAMMA.DIST(4.79, 1.234, 7, TRUE)', near(0.38911656554270724, 1e-12)], // Sheets sample; scipy
	['=GAMMADIST(10.00001131, 9, 2, TRUE)', near(0.0680940038697872, 1e-11)], // Excel: 0.068094
	['=GAMMA.DIST(-1, 2, 2, TRUE)', error('#NUM!')],
	['=GAMMA.DIST(1, 0, 2, TRUE)', error('#NUM!')], // Sheets: alpha above 0
	['=GAMMA.DIST(0, 1, 2, FALSE)', error('#NUM!')], // Sheets: x above 0 when alpha ≤ 1 and density
	['=GAMMA.INV(0.3, 5, 1)', 3.633609083], // Sheets
	['=GAMMAINV(0.65, 4, 2)', near(8.909358869077844, 1e-12)], // Sheets sample; scipy
	['=GAMMA.INV(1.5, 4, 2)', error('#NUM!')],
	['=GAMMA.DIST(1E10, 1E10, 1, TRUE)', near(0.5000013298076014, 1e-11)], // scipy; formula.js: 3.99e-6
	['=GAMMA.INV(0.5000013298076014, 1E10, 1)', near(1e10, 1e-12)],
	['=BETA.DIST(0.3, 5, 1, -1, 1)', 0.1160290625], // Sheets (always cumulative)
	['=BETADIST(0.42, 3, 8)', near(0.862839316956736, 1e-11)], // Sheets sample; scipy
	['=BETA.DIST(0.65, 1.234, 7, 0.5, 3)', 0.2555978311449443], // Sheets sample; mpmath
	['=BETA.DIST(2, 5, 1, -1, 1)', error('#NUM!')], // Sheets: value within the bounds
	['=BETA.DIST(0.5, 0, 1)', error('#NUM!')], // Sheets: alpha positive
	['=BETA.DIST(0.3, 0.5, 0.5)', near(0.3690101195655454, 1e-12)], // mpmath; formula.js: 0.36901011729
	['=BETA.INV(0.13, 5, 1, -1, 1)', near(0.3298990204194987, 1e-12)], // Sheets: 0.33
	['=BETAINV(0.65, 1.234, 7, 1, 3)', 1.340884051560139], // Sheets sample; mpmath
	['=BETA.INV(0.685470581, 8, 10, 1, 3)', near(2, 1e-9)], // Excel: 2
	['=BETA.INV(2, 8, 10)', error('#NUM!')],
	['=BETA.INV(0.3, 8, 10)', near(0.3809495642112765, 1e-12)], // mpmath; formula.js: 0.38094956561
	['=EXPON.DIST(4, 0.5, FALSE)', near(0.06766764161830635, 1e-13)], // Sheets sample; scipy
	['=EXPONDIST(0.2, 10, TRUE)', near(0.8646647167633873, 1e-13)], // Excel: 0.86466472
	['=EXPON.DIST(1, 0, TRUE)', error('#NUM!')],
	['=WEIBULL(2.4, 2, 3, TRUE)', near(0.47270757595695145, 1e-13)], // Sheets sample; scipy
	['=WEIBULL.DIST(105, 20, 100, TRUE)', near(0.9295813900692769, 1e-13)], // Excel: 0.929581
	['=WEIBULL.DIST(105, 20, 100, FALSE)', near(0.035588864024504334, 1e-12)], // Excel: 0.035589
	['=WEIBULL(1, 0, 3, TRUE)', error('#NUM!')], // Sheets: shape above 0
	['=UNIFORM.DIST(3, 2, 6, TRUE)', 0.25],
	['=UNIFORM.DIST(3, 2, 6, FALSE)', 0.25],
	['=UNIFORM.DIST(7, 2, 6, FALSE)', 0],
	['=UNIFORM.INV(0.5, 2, 6)', 4],
	['=UNIFORM.INV(0.5, 6, 2)', error('#NUM!')]
])

table('discrete', [
	['=BINOM.DIST(3, 10, 0.5, FALSE)', 0.1171875], // task
	['=BINOM.DIST(6, 10, 0.5, TRUE)', 0.828125], // Excel: 0.828125
	['=BINOMDIST(4, 100, 0.005, FALSE)', near(0.0015146682842220006, 1e-12)], // Sheets sample; scipy
	['=BINOMDIST(4, 100, 0.005)', near(0.0015146682842220006, 1e-12)], // Sheets: cumulative FALSE by default
	['=BINOM.DIST(3.9, 10, 0.5, FALSE)', 0.1171875], // truncated
	['=BINOM.DIST(11, 10, 0.5, FALSE)', error('#NUM!')],
	['=BINOM.DIST(3, 10, 1.5, FALSE)', error('#NUM!')],
	['=BINOM.DIST(3, 100, 0.3, TRUE)', near(4.425285341991696e-12, 1e-12)], // mpmath; formula.js: 0 (rounded to 10 decimals)
	['=BINOM.DIST(10, 100, 0.3, TRUE)', near(1.555565931678054e-6, 1e-12)], // mpmath; formula.js: 1.5556e-6
	['=BINOM.DIST(5E8, 1E9, 0.5, TRUE)', near(0.500012615662, 1e-11)], // ½ + ½ × the middle term √(2/(π·1E9)); before: 0.48152
	['=BINOM.INV(1E9, 0.5, 0.5)', 500000000],
	['=BINOM.INV(1E300, 0.5, 0.5)', error('#NUM!')], // too many trials to count; this looped for good before
	['=BINOM.INV(6, 0.5, 0.75)', 4], // Excel: 4
	['=CRITBINOM(100, 0.005, 0.8)', 1], // Sheets sample; scipy
	['=BINOM.INV(6, 2, 0.75)', error('#NUM!')],
	['=POISSON.DIST(2, 5, TRUE)', near(0.12465201948308108, 1e-13)], // Excel: 0.124652
	['=POISSON(2, 5, FALSE)', near(0.08422433748856832, 1e-13)], // Excel: 0.084224
	['=POISSON.DIST(2.4, 1, FALSE)', near(0.18393972058572117, 1e-13)], // Sheets sample: x truncated to 2
	['=POISSON.DIST(-1, 5, TRUE)', error('#NUM!')],
	['=POISSON.DIST(150, 150, FALSE)', near(0.032555409456836551, 1e-12)], // mpmath; formula.js: #NUM! (λᵏ/k! overflows)
	['=POISSON.DIST(1000, 1000, TRUE)', near(0.508409367168506, 1e-12)], // scipy; formula.js: #NUM!
	['=POISSON.DIST(0, 0, FALSE)', 1],
	['=HYPGEOM.DIST(1, 4, 8, 20, TRUE)', near(0.4654282765737874, 1e-12)], // Excel: 0.4654
	['=HYPGEOMDIST(1, 4, 8, 20, FALSE)', near(0.36326109391124867, 1e-12)], // Excel: 0.3633
	['=HYPGEOMDIST(4, 12, 20, 40, TRUE)', near(0.15042239124552806, 1e-12)], // Sheets sample; scipy
	['=HYPGEOM.DIST(40, 500, 100, 1000, FALSE)', near(0.009154617492947367, 1e-10)], // scipy; formula.js: nothing (overflow)
	['=HYPGEOM.DIST(5, 4, 8, 20, FALSE)', error('#NUM!')], // more successes than draws
	['=HYPGEOM.DIST(1, 4, 8, 0, FALSE)', error('#NUM!')],
	['=HYPGEOM.DIST(40, 500, 100, 1000, TRUE)', near(0.022380751372507876, 1e-11)], // scipy
	['=HYPGEOM.DIST(60, 500, 100, 1000, TRUE)', near(0.9867738661204395, 1e-11)], // scipy
	['=HYPGEOM.DIST(5000000, 10000000, 10000000, 20000000, TRUE)', near(0.50017841240492481, 1e-13)], // mpmath (½ + ½ × the middle term); summed term by term it took 1.65 s
	['=NEGBINOM.DIST(10, 5, 0.25, TRUE)', near(0.3135140584781766, 1e-13)], // Excel: 0.313514
	['=NEGBINOMDIST(10, 5, 0.25)', near(0.05504866037517787, 1e-13)], // Excel: 0.055049
	['=NEGBINOMDIST(4, 2, 0.1, TRUE)', near(0.114265, 1e-12)], // Sheets sample; scipy
	['=NEGBINOM.DIST(10, 0, 0.25, TRUE)', error('#NUM!')],
	['=NEGBINOM.DIST(1000, 1000, 0.5, FALSE)', near(0.0089195055729271604, 1e-12)], // mpmath; formula.js: #NUM!
	['=NEGBINOM.DIST(1E9, 1E9, 0.5, TRUE)', near(0.50000892062057965, 1e-11)], // mpmath (½ + the middle term)
	['=NEGBINOM.DIST(0, 3, 1, FALSE)', 1]
])

describe('huge counts', () => {
	// → formula.js summed one term per count: POISSON.DIST(1E9, 1E9, TRUE) ran for over 20 s on the
	//   main thread. The bound is loose (a slow machine), the old cost far beyond it.
	test('cumulative Poisson and negative binomial at a billion return at once', () => {
		const started = performance.now()
		expect(mismatchFree(calc('=POISSON.DIST(1E9, 1E9, TRUE)'), 0.500008410441739)).toBe(true) // scipy
		expect(mismatchFree(calc('=NEGBINOM.DIST(1E9, 1E9, 0.5, TRUE)'), 0.50000892062057965)).toBe(true)
		expect(performance.now() - started).toBeLessThan(1000)
	})
})

describe('registered names', () => {
	test('every distribution asked for, with the older names, is registered', () => {
		const names = `NORM.DIST NORM.INV NORM.S.DIST NORM.S.INV T.DIST T.DIST.2T T.DIST.RT T.INV T.INV.2T CHISQ.DIST CHISQ.DIST.RT CHISQ.INV
			CHISQ.INV.RT F.DIST F.DIST.RT F.INV F.INV.RT BINOM.DIST BINOM.INV POISSON.DIST EXPON.DIST GAMMA.DIST GAMMA.INV BETA.DIST BETA.INV
			LOGNORM.DIST LOGNORM.INV WEIBULL.DIST HYPGEOM.DIST NEGBINOM.DIST STANDARDIZE NORMDIST NORMINV NORMSDIST NORMSINV TDIST TINV CHIDIST
			CHIINV FDIST FINV BINOMDIST CRITBINOM POISSON EXPONDIST GAMMADIST GAMMAINV BETADIST BETAINV LOGNORMDIST LOGINV WEIBULL HYPGEOMDIST
			NEGBINOMDIST UNIFORM.DIST UNIFORM.INV`.split(/\s+/)
		expect(names.filter((name) => !functionDefinitions.has(name))).toEqual([])
	})
})
