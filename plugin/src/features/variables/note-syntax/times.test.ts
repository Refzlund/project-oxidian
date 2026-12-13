/*
	Times in a zone in note maths ([[Unit conversions]]): `15:00 CET in PST` and its forms, daylight saving
	on the date involved (both changes of the year, both hemispheres), the hour skipped and the hour
	repeated, the keyword rules, saving and reading back, and which prose stays prose.

	→ NOTE: every expected clock here comes from the zones' published rules, not from `Intl` itself, so
	  a test fails when the conversion is wrong, not only when it changes. Times with no date are checked
	  against a date written out, the same day's, since their date is today.
*/

import { describe, expect, setSystemTime, test } from 'bun:test'
import { compareValues, equalValues, sameValue } from '../../math/compare'
import { readDate } from '../../math/kinds/date'
import { zoneNamed } from '../../math/units/time-zones'
import { dateValue, isRich, type DateValue } from '../../math/value'
import { evaluateNote } from '../evaluate'
import { evaluate, formatValue, parseStrict, readsAsNoteMaths, type Result } from '../expression'
import { findQuery } from '../query'
import { scan } from '../scan'
import { savedByOlderVersion } from '../older-saves'
import { exactEntry } from '../saved-values'
import { unitHover } from '../unit-hover'
import { inZoneResult } from './times'

/** A result as a note shows it, or `error: …`. */
const shown = (result: Result): string => ('value' in result ? formatValue(result.value) : `error: ${result.error}`)

/** One expression's result. */
function result(text: string): Result {
	const node = parseStrict(text)
	if (!node) return { error: 'not maths' }
	return evaluate(node, { variable: (name) => ({ error: `$${name} is not assigned above this line` }), reference: () => ({ error: 'No reference' }) })
}

/** One expression's value as shown, or `not maths`. */
const value = (text: string): string => (parseStrict(text) ? shown(result(text)) : 'not maths')

/** A note's answers by their calculation, as shown. */
function answers(note: string): Record<string, string> {
	const evaluation = evaluateNote(scan(note), { external: () => ({ error: 'No such note' }), isThisNote: () => false })
	return Object.fromEntries(evaluation.answers.map((answer) => [answer.query.expression, shown(answer.result)]))
}

/** Runs `check` with the clock set to a moment, then puts the clock back. */
function atTime(iso: string, check: () => void) {
	setSystemTime(new Date(iso))
	try {
		check()
	} finally {
		setSystemTime()
	}
}

/** Today as `YYYY-MM-DD` in a zone, the date a time written without one is on. */
function todayIn(region: string): string {
	return new Intl.DateTimeFormat('en-CA', { timeZone: region, year: 'numeric', month: '2-digit', day: '2-digit' }).format(Date.now())
}

describe("the task note's form", () => {
	test('15:00 CET in PST, on a winter date and a summer one', () => {
		expect(value('2026-12-12 15:00 CET in PST')).toBe('2026-12-12 06:00 PST')
		// In July Paris is UTC+2 and Los Angeles UTC−7: still nine hours apart, labelled for summer.
		expect(value('2026-07-01 15:00 CET in PST')).toBe('2026-07-01 06:00 PDT')
		expect(value('2026-07-01 15:00 CEST to PDT')).toBe('2026-07-01 06:00 PDT')
	})

	test('a time with no date is on today, as the same time with today written out', () => {
		const today = todayIn('Europe/Paris')
		expect(`${today} ${value('15:00 CET in PST')}`).toBe(value(`${today} 15:00 CET in PST`))
		// One that lands on another date says which: 01:00 in Paris is 16:00 the day before in Los Angeles.
		expect(value('01:00 CET in PST')).toMatch(/^\d{4}-\d{2}-\d{2} 16:00 P[SD]T$/)
	})

	test("today is the date in the time's own zone, not in UTC", () => {
		// 14:30 UTC on April 4 is already 01:30 on April 5 in Sydney, where daylight saving ends that night:
		// noon there is then 02:00 UTC (AEST, +10), where on April 4 it was 01:00 (AEDT, +11).
		setSystemTime(new Date('2026-04-04T14:30:00Z'))
		try {
			expect(value('12:00 AEST in UTC')).toBe('02:00 UTC')
		} finally {
			setSystemTime()
		}
	})

	test('a note answers it, with = after it', () => {
		expect(answers('Call at 2026-12-12 15:00 CET in PST =\n')).toEqual({ '2026-12-12 15:00 CET in PST': '2026-12-12 06:00 PST' })
	})
})

describe('daylight saving on the date involved', () => {
	test("the weeks between Europe's and America's changes, both in spring and in autumn", () => {
		// 2026: the US moves on March 8 and back on November 1; the EU on March 29 and back on October 25.
		expect(value('2026-03-20 12:00 CET in EST')).toBe('2026-03-20 07:00 EDT')
		expect(value('2026-04-10 12:00 CET in EST')).toBe('2026-04-10 06:00 EDT')
		expect(value('2026-10-28 12:00 CET in EST')).toBe('2026-10-28 07:00 EDT')
		expect(value('2026-11-10 12:00 CET in EST')).toBe('2026-11-10 06:00 EST')
	})

	test('the southern hemisphere saves daylight in the northern winter', () => {
		// Sydney is UTC+11 in January and UTC+10 in July; London UTC+0 and UTC+1.
		expect(value('2026-01-15 09:00 AEST in GMT')).toBe('2026-01-14 22:00 GMT')
		expect(value('2026-01-15 09:00 AEST in Europe/London')).toBe('2026-01-14 22:00 Europe/London')
		expect(value('2026-07-15 09:00 AEST in BST')).toBe('2026-07-15 00:00 BST')
	})

	test('a time in the hour skipped in spring is read an hour later; one in the hour repeated, as the first', () => {
		// Paris skips 02:00–03:00 on 2026-03-29 and repeats it on 2026-10-25.
		expect(value('2026-03-29 02:30 CET in UTC')).toBe('2026-03-29 01:30 UTC')
		expect(value('2026-10-25 02:30 CET in UTC')).toBe('2026-10-25 00:30 UTC')
		expect(value('2026-10-25 03:30 CET in UTC')).toBe('2026-10-25 02:30 UTC')
	})
})

describe('forms', () => {
	test('12-hour times, seconds, fixed offsets and zone names', () => {
		expect(value('2026-12-12 3pm PST in CET')).toBe('2026-12-13 00:00 CET')
		expect(value('2026-12-12 3:30 p.m. EST to UTC')).toBe('2026-12-12 20:30 UTC')
		expect(value('2026-12-12 12 am UTC in UTC+5:30')).toBe('2026-12-12 05:30 UTC+5:30')
		expect(value('2026-12-12 12pm UTC-3 in UTC')).toBe('2026-12-12 15:00 UTC')
		expect(value('2026-12-12 10:15:30 europe/copenhagen in Asia/Tokyo')).toBe('2026-12-12 18:15:30 Asia/Tokyo')
		expect(value('2026-12-12 15:00 UTC+02:00 in UTC')).toBe('2026-12-12 13:00 UTC')
	})

	test('a conversion that crosses midnight shows the date it lands on', () => {
		expect(value('2026-12-12 01:00 CET in PST')).toBe('2026-12-11 16:00 PST')
		expect(value('2026-12-12 23:00 PST in JST')).toBe('2026-12-13 16:00 JST')
	})

	test('a time alone moved off its day by a duration keeps the days it moved, from today, never in 1899', () => {
		atTime('2026-12-12T23:30:00Z', () => {
			// Paris is already on December 13.
			expect(value('23:00 CET + 2 hours')).toBe('2026-12-14 01:00 CET')
		})
		atTime('2026-12-12T12:00:00Z', () => {
			expect(value('23:00 CET + 2 hours')).toBe('2026-12-13 01:00 CET')
			// 01:00 tomorrow in Paris is still today, 16:00, in Los Angeles.
			expect(value('23:00 CET + 2 hours in PST')).toBe('16:00 PST')
			expect(value('01:00 CET - 2 hours in UTC')).toBe('2026-12-11 22:00 UTC')
			expect(value('2 hours + 23:00 CET')).toBe('2026-12-13 01:00 CET')
			expect(value('15:00 CET + 2 hours')).toBe('17:00 CET')
		})
	})

	test('a time moved past midnight still follows the time it came from, at every hour of the day', () => {
		const note = [
			'**$start = 22:00 CET**',
			'**$end = $start + 3 hours**',
			'($end - $start) * 24 =',
			'$end > $start =',
			'($end - 16:00 PST) * 24 =',
			'**$early = 01:00 CET - 2 hours**',
			'(01:00 CET - $early) * 24 ='
		].join('\n')
		for (const now of ['2026-12-12T12:00:00Z', '2026-12-12T23:30:00Z']) {
			atTime(now, () => {
				expect(answers(note)).toEqual({
					'($end - $start) * 24': '3',
					'$end > $start': 'TRUE',
					'($end - 16:00 PST) * 24': '0',
					'(01:00 CET - $early) * 24': '2'
				})
			})
		}
	})

	test('a time with a zone moves only by a duration: a plain number or another operator is refused', () => {
		const refused = { error: 'A time with a zone moves only by a duration, as in 15:00 CET + 2 hours.', code: '#VALUE!' as const }
		expect(result('9:30 CET + 2')).toEqual(refused)
		expect(result('9:30 CET - 2')).toEqual(refused)
		expect(result('9:30 CET - 5 km')).toEqual(refused)
		expect(result('2 + 9:30 CET')).toEqual(refused)
		expect(result('9:30 CET * 2')).toEqual(refused)
		expect(result('2 hours - 9:30 CET')).toEqual(refused)
		expect(result('9:30 CET + 5 km')).toEqual(refused)
		expect(result('17:00 CET + 08:00 PST')).toEqual({ error: expect.stringContaining('only subtract'), code: '#VALUE!' })
	})

	test('a list converts element by element, and arithmetic keeps the zone', () => {
		expect(value('2026-12-12 15:00 CET + 2 hours in PST')).toBe('2026-12-12 08:00 PST')
		expect(value('{2026-12-12 09:00 CET, 2026-12-12 17:00 CET} in EST')).toBe('2026-12-12 03:00 EST, 2026-12-12 11:00 EST')
		expect(value('2026-12-12 15:00 CET + 30 min')).toBe('2026-12-12 15:30 CET')
	})

	test('times in two zones subtract and order by the moments they mean', () => {
		expect(value('(2026-12-12 17:00 CET - 2026-12-12 08:00 PST) * 24')).toBe('0')
		expect(value('(2026-12-12 17:00 CET - 2026-12-12 08:00 EST) * 24')).toBe('3')
		expect(value('2026-12-12 17:00 CET < 2026-12-12 12:00 EST')).toBe('TRUE')
		expect(value('2026-12-12 17:00 CET < 2026-12-12 11:00 EST')).toBe('FALSE')
		expect(result('2026-12-12 17:00 CET - TODAY()')).toEqual({ error: expect.stringContaining('write the zone of each'), code: '#VALUE!' })
		// A date with no zone is in the device's own clock, so comparing with one would differ from device to device.
		expect(result('2026-12-12 15:30 CET < DATE(2026, 12, 12)')).toEqual({ error: expect.stringContaining('both have a time zone'), code: '#VALUE!' })
		expect(equalValues(dateValue(46368.5, 'datetime', 'CET'), dateValue(46368.5, 'datetime'))).toEqual(expect.objectContaining({ error: '#VALUE!' }))
	})

	test('two times alone are put on one date, so their difference is the same at every hour of the day', () => {
		// At 23:30 UTC Paris has reached tomorrow and Los Angeles hasn't; at 03:00 and at noon both agree.
		for (const now of ['2026-12-12T23:30:00Z', '2026-12-13T03:00:00Z', '2026-12-12T12:00:00Z']) {
			atTime(now, () => {
				expect(value('(17:00 CET - 08:00 PST) * 24')).toBe('0')
				expect(value('(01:00 JST - 23:00 PST) * 24')).toBe('-39')
				expect(value('17:00 CET < 10:00 EST')).toBe('FALSE')
				expect(value('17:00 CET <> 08:00 PST')).toBe('FALSE')
				// A time alone beside a dated one is on that one's date.
				expect(value('(2026-07-01 17:00 CET - 08:00 PST) * 24')).toBe('0')
				expect(value('(08:00 PDT - 2026-07-01 17:00 CET) * 24')).toBe('0')
			})
		}
	})
})

describe('what is not a time in a zone', () => {
	test('a time needs its zone, a 24-hour time its minutes, and the names their capitals', () => {
		expect(readsAsNoteMaths('15:00 in PST')).toBe(false)
		expect(readsAsNoteMaths('15 CET in PST')).toBe(false)
		expect(readsAsNoteMaths('15:00 cet in PST')).toBe(false)
		expect(readsAsNoteMaths('25:00 CET in PST')).toBe(false)
		expect(readsAsNoteMaths('13pm CET in PST')).toBe(false)
		expect(readsAsNoteMaths('15:00 CETX in PST')).toBe(false)
		expect(readsAsNoteMaths('15:00 Mars/Base in PST')).toBe(false)
		expect(readsAsNoteMaths('15:00CET in PST')).toBe(false)
		// No clock is 15 hours ahead of UTC: not `UTC` and then plus 15 days.
		expect(readsAsNoteMaths('15:00 UTC+15 in PST')).toBe(false)
	})

	test('a zone after in or to only where a time with a zone or a variable came before', () => {
		// `CT` is the carat and `PT` the pint, never zones.
		expect(value('5 g in CT')).toBe('25 ct')
		expect(readsAsNoteMaths('5 in EST')).toBe(false)
		expect(readsAsNoteMaths('5 km to EST')).toBe(false)
		expect(readsAsNoteMaths('2026-12-12 15:00 CETin PST')).toBe(false)
		expect(readsAsNoteMaths('2026-12-12 15:00 CET inPST')).toBe(false)
		expect(readsAsNoteMaths('2026-12-12 15:00 CET into PST')).toBe(false)
		expect(value('$t in PST')).toBe('error: $t is not assigned above this line')
	})

	test('a lone time with its zone asks for nothing, and only a time converts to a zone', () => {
		expect(findQuery('Meet at 15:00 CET =')).toBeNull()
		expect(answers('**$n = 5**\n$n in PST =\n')).toEqual({ '$n in PST': 'error: Only a time with its zone converts to PST, as in 15:00 CET in PST' })
	})

	test('a time with no zone has none to convert from', () => {
		expect(answers('**$t = NOW()**\n$t in PST =\n')).toEqual({
			'$t in PST': 'error: This time has no zone to convert from: write one after it, as in 15:00 CET in PST'
		})
	})
})

describe('zones', () => {
	test('a southern zone is labelled for its own summer, and GMT is a fixed offset, not London in summer', () => {
		expect(value('2026-01-15 00:00 UTC in AEST')).toBe('2026-01-15 11:00 AEDT')
		expect(value('2026-07-15 00:00 UTC in AEDT')).toBe('2026-07-15 10:00 AEST')
		expect(value('2026-07-15 12:00 UTC in GMT')).toBe('2026-07-15 12:00 GMT')
	})

	test('a zone name keeps its spelling exactly as written, whatever the engine resolves it to', () => {
		// V8 resolves Europe/Kyiv, and europe/kyiv, to Europe/Kiev; JavaScriptCore to Europe/Kyiv. The file keeps what was written.
		expect(zoneNamed('Europe/Kyiv')?.text).toBe('Europe/Kyiv')
		expect(zoneNamed('Asia/Kolkata')?.text).toBe('Asia/Kolkata')
		expect(zoneNamed('europe/copenhagen')?.text).toBe('europe/copenhagen')
	})

	test('a zone this device does not know says so', () => {
		const zone = zoneNamed('PST')
		if (!zone) throw new Error('no PST')
		expect(inZoneResult(dateValue(0.25, 'time', 'Mars/Base'), zone, Date.now())).toEqual({ error: "This device doesn't know the time zone Mars/Base" })
	})

	test('none of the abbreviations is a unit, and an ambiguous one says how it was read', () => {
		expect(zoneNamed('CST')?.region).toBe('America/Chicago')
		expect(unitHover('2026-12-12 15:00 CST in IST')).toBe(
			"CST is read as US Central time; for China's write Asia/Shanghai\nIST is read as India's time; for Ireland's write Europe/Dublin, for Israel's Asia/Jerusalem"
		)
		expect(unitHover('2026-12-12 15:00 CET in PST')).toBeNull()
	})
})

describe('saving', () => {
	test('a zoned answer saves as its text and reads back as the same value', () => {
		const answer = result('2026-07-01 15:00 CET in PST')
		if (!('value' in answer)) throw new Error('no value')
		const entry = exactEntry(answer.value)
		const saved = entry ?? formatValue(answer.value)
		expect(saved).toBe('2026-07-01 06:00 PDT')
		expect(readDate(saved)).toEqual(answer.value as never)
		expect(readDate('2026-07-01 06:00 Europe/Copenhagen')).toEqual(dateValue(readDate('2026-07-01 06:00')?.serial ?? 0, 'datetime', 'Europe/Copenhagen'))
		expect(readDate('2026-07-01 CET')).toBeNull()
	})

	test("an older version's save of the same assignment (its text) is left alone", () => {
		const answer = result('2026-07-01 15:00 CET in PST')
		expect('value' in answer && savedByOlderVersion('2026-07-01 15:00 CET in PST', answer.value)).toBe(true)
	})

	test('two zoned values order by their moment', () => {
		const paris = result('2026-12-12 17:00 CET')
		const pacific = result('2026-12-12 08:00 PST')
		if (!('value' in paris) || !('value' in pacific) || !isRich(paris.value) || !isRich(pacific.value)) throw new Error('no values')
		expect(compareValues(paris.value, pacific.value)).toBe(0)
		// The same moment, but not the same value: each is shown and saved in its own zone.
		expect(sameValue(paris.value, pacific.value)).toBe(false)
		expect(sameValue(paris.value, dateValue((paris.value as DateValue).serial, 'datetime', 'PST'))).toBe(false)
	})
})
