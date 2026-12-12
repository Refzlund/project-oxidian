/*
	Currency rates: reading the ECB's XML, what a conversion says with no rates, stale rates and fetching
	turned off, and conversions by the fixture's rates. Nothing here reaches the network but the one test
	against the real ECB file, which `OXIDIAN_OFFLINE=1` skips (as the updates test is skipped).
*/

import { afterEach, describe, expect, test } from 'bun:test'
import { isCellError } from '../../sheets/model'
import { convertAmount } from './convert'
import {
	currentRates,
	euroPer,
	isRates,
	onRatesChanged,
	onRatesNeeded,
	ratesNote,
	readEcbRates,
	refreshAfterMs,
	setCurrencyFetching,
	setRates
} from './currency'
import { ecbDailyXml } from './ecb-fixture'
import { isUnitProblem, parseUnit, type Unit } from './unit'

/** A unit that must read. */
function unit(text: string): Unit {
	const reading = parseUnit(text)
	if (!reading || isUnitProblem(reading)) throw new Error(text)
	return reading
}

/** The fixture's rates, fetched just now. */
const fixtureRates = () => readEcbRates(ecbDailyXml, Date.now())

afterEach(() => {
	setRates(null)
	setCurrencyFetching(true)
	onRatesNeeded(null)
})

describe("the ECB's daily XML", () => {
	test('reads its day and every rate, the euro being 1', () => {
		const rates = readEcbRates(ecbDailyXml, 5)
		expect(rates).toEqual({ date: '2026-12-11', fetchedAt: 5, perEuro: { EUR: 1, USD: 1.05, JPY: 160, DKK: 7.46, GBP: 0.84, SEK: 11.5, NOK: 11.8, CHF: 0.94 } })
	})

	test('an error page or a changed format is no rates', () => {
		expect(readEcbRates('<html>Service unavailable</html>', 0)).toBeNull()
		expect(readEcbRates("<Cube time='2026-12-11'></Cube>", 0)).toBeNull()
	})

	test('only what this module wrote passes for cached rates', () => {
		expect(isRates(fixtureRates())).toBe(true)
		expect(isRates({ date: '2026-12-11', perEuro: { USD: -1 }, fetchedAt: 0 })).toBe(false)
		expect(isRates({ date: 'yesterday', perEuro: {}, fetchedAt: 0 })).toBe(false)
		expect(isRates(null)).toBe(false)
	})
})

describe('converting currencies', () => {
	test('with no rates yet: no answer, a reason, and one request for rates', () => {
		let asked = 0
		onRatesNeeded(() => asked++)
		const answer = convertAmount(250, unit('USD'), unit('DKK'))
		expect(isCellError(answer) && answer.message).toContain('No currency rates yet')
		expect(asked).toBe(1)
	})

	test('with fetching turned off: no request, and the reason names the setting', () => {
		let asked = 0
		onRatesNeeded(() => asked++)
		setCurrencyFetching(false)
		const answer = convertAmount(250, unit('USD'), unit('DKK'))
		expect(isCellError(answer) && answer.message).toContain('turned off')
		expect(asked).toBe(0)
	})

	test('by the rates, through the euro: 250 USD in DKK, € in £, kr in yen', () => {
		setRates(fixtureRates())
		expect(convertAmount(250, unit('USD'), unit('DKK'))).toBe(Number(((250 / 1.05) * 7.46).toPrecision(15)))
		expect(convertAmount(10, unit('€'), unit('£'))).toBe(8.4)
		expect(convertAmount(746, unit('kr'), unit('JPY'))).toBe(16000)
	})

	test('a currency the rates lack says so', () => {
		setRates(fixtureRates())
		const answer = convertAmount(1, unit('USD'), unit('INR'))
		expect(isCellError(answer) && answer.message).toBe('The rates from the European Central Bank have no rate for INR.')
	})

	test('rates a day old are used, and asked for again; fresh ones are not asked for', () => {
		let asked = 0
		onRatesNeeded(() => asked++)
		setRates({ ...(fixtureRates() as NonNullable<ReturnType<typeof fixtureRates>>), fetchedAt: Date.now() - refreshAfterMs - 1 })
		expect(convertAmount(1, unit('EUR'), unit('USD'))).toBe(1.05)
		expect(asked).toBe(1)
		setRates(fixtureRates())
		expect(euroPer('USD')).toBeCloseTo(1 / 1.05, 15)
		expect(asked).toBe(1)
	})

	test('arriving rates tell every listener', () => {
		let told = 0
		const stop = onRatesChanged(() => told++)
		setRates(fixtureRates())
		stop()
		setRates(null)
		expect(told).toBe(1)
		expect(currentRates()).toBeNull()
	})
})

describe('the hover', () => {
	test("names the rates' date and who published them, and says when they are out of date", () => {
		expect(ratesNote('2026-12-12')).toBeNull()
		setRates(fixtureRates())
		expect(ratesNote('2026-12-12')).toBe('Rates of 2026-12-11 from the European Central Bank')
		expect(ratesNote('2026-12-20')).toBe('Rates of 2026-12-11 from the European Central Bank, 9 days old: they could not be updated')
		setCurrencyFetching(false)
		expect(ratesNote('2026-12-20')).toBe("Rates of 2026-12-11 from the European Central Bank, 9 days old: fetching them is turned off in Oxidian's settings")
	})
})

// The real file, to catch the ECB changing its format; skipped offline, as the updates test is.
test.skipIf(!!process.env.OXIDIAN_OFFLINE)("reads the ECB's real daily file", async () => {
	const response = await fetch('https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml')
	const rates = readEcbRates(await response.text(), Date.now())
	expect(rates?.perEuro.USD).toBeGreaterThan(0)
	expect(Object.keys(rates?.perEuro ?? {}).length).toBeGreaterThan(20)
})
