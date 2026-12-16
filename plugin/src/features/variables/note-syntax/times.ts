/*
	──────────────────────────────
	   Note maths: times in a zone
	──────────────────────────────
	A time with its zone (`15:00 CET`, `3pm PST`, `9:30 am Europe/London`, `2026-07-01 15:00 UTC+2`) and
	`in` or `to` a zone after it ([[Unit conversions]]): `15:00 CET in PST =` is 06:00 PST. The zones and
	their clocks are `math/units/time-zones.ts`; the conversion itself is the `convert` node's, worked out
	by `units.ts` when its target is a zone rather than a unit (`inZoneResult`).

	→ KEY: only a time WITH a zone is read: `15:00` alone, and a time with no zone from NOW(), stay what they
	  were, since the device's own zone would make the file mean something else on each device (decision 7).
	→ KEY: the same keyword rules as units (`units.ts`): `in` or `to`, then at least one space, then the
	  zone, never inside a longer word. A zone is read after `in`/`to` only where a time with a zone, a
	  `$variable` or a reference came before it in the calculation, so `5 km in CT` stays carats and a
	  sentence ending "… to EST" stays prose.
	→ NOTE: 24-hour times need their minutes (`15:00 CET`, not `15 CET`); 12-hour ones may leave them out
	  (`3pm CET`, `3:30 p.m. CET`).
*/

import { readDate } from '../../math/kinds/date'
import { inZone, readZoneAt, type Zone } from '../../math/units/time-zones'
import { dateValue, isRich } from '../../math/value'
import type { Result } from '../expression'
import type { Notation } from './grammar'
import type { Token, TokenReader } from './tokens'

/** An optional ISO date, then a time: `15:00`, `15:00:30`, `3pm`, `3:30 PM`, `9 a.m.`. */
const timePattern = /(?:(\d{4}-\d{2}-\d{2}) )?(\d{1,2})(?::(\d{2})(?::(\d{2}))?)?(?: ?(am|pm|AM|PM|a\.m\.|p\.m\.))?(?![\d:])/y

/** The serial of a time of day (a fraction of a day), or null when it is no time: `25:00`, `13pm`, `15` with no minutes or am/pm. */
function timeOfDay(hourText: string, minuteText: string | undefined, secondText: string | undefined, half: string | undefined): number | null {
	let hour = Number(hourText)
	const minute = Number(minuteText ?? 0)
	const second = Number(secondText ?? 0)
	if ((minuteText === undefined && half === undefined) || minute > 59 || second > 59) return null
	if (half === undefined) {
		if (hour > 23) return null
	} else {
		if (hour < 1 || hour > 12) return null
		// 12 am is midnight and 12 pm noon.
		hour = (hour % 12) + (half.toLowerCase().startsWith('p') ? 12 : 0)
	}
	return (hour * 3600 + minute * 60 + second) / 86_400
}

/** A time with its zone after at least one space, its date before it when written. */
const timeReader: TokenReader = {
	order: 140,
	read({ text }, at) {
		timePattern.lastIndex = at
		const match = timePattern.exec(text)
		if (!match) return null
		const time = timeOfDay(match[2], match[3], match[4], match[5])
		const day = match[1] === undefined ? 0 : readDate(match[1])?.serial
		if (time === null || day === undefined) return null
		let zoneAt = timePattern.lastIndex
		while (text[zoneAt] === ' ') zoneAt++
		const zone = zoneAt > timePattern.lastIndex ? readZoneAt(text, zoneAt) : null
		if (!zone) return null
		const part = match[1] === undefined ? 'time' : 'datetime'
		return { kind: 'time', serial: day + time, part, zone: zone.zone.text, start: at, end: zone.end }
	}
}

/** Tokens a value with a zone may come from: a time written with one, or a `$variable` or reference holding one. */
const mayHoldZone = (token: Token): boolean => token.kind === 'time' || token.kind === 'variable' || token.kind === 'reference'

/** `in` or `to`, at least one space, then a zone: what a time is converted to. Read only after a token `mayHoldZone`. */
const zoneConvertReader: TokenReader = {
	// After `units.ts`'s convert reader, so a unit is read first where a name could be both.
	order: 225,
	read({ text }, at, before) {
		const word = text.slice(at, at + 2)
		if (word !== 'in' && word !== 'to') return null
		// (After the word: looking through every token read so far at every token made a long formula quadratic.)
		if (!before.some(mayHoldZone)) return null
		let zoneAt = at + 2
		while (text[zoneAt] === ' ' || text[zoneAt] === '\t') zoneAt++
		const read = zoneAt > at + 2 ? readZoneAt(text, zoneAt) : null
		return read ? { kind: 'convert', unit: read.zone.text, start: at, end: read.end } : null
	}
}

/**
 * A value converted to a zone's clock: a time with a zone, or each element of a list or array.
 * @param now - the moment it is now, which gives a time alone its date (`time-zones.ts`)
 */
export function inZoneResult(value: unknown, zone: Zone, now: number): Result {
	if (Array.isArray(value)) {
		const items: unknown[] = []
		for (const item of value) {
			const result = inZoneResult(item, zone, now)
			if ('error' in result) return result
			items.push(result.value)
		}
		return { value: items }
	}
	if (!isRich(value) || value.kind !== 'date') return { error: `Only a time with its zone converts to ${zone.text}, as in 15:00 CET in ${zone.text}` }
	const converted = inZone(value, zone, now)
	if (converted) return { value: converted }
	if (value.zone !== undefined) return { error: `This device doesn't know the time zone ${value.zone}` }
	return { error: `This time has no zone to convert from: write one after it, as in 15:00 CET in ${zone.text}` }
}

/** Times with their zone, and `in`/`to` a zone. */
export const times: Notation = {
	name: 'times',
	readers: [timeReader, zoneConvertReader],
	prefix: [
		{
			symbol: 'time',
			parse: (token) =>
				token.kind === 'time' ? { type: 'value', value: dateValue(token.serial, token.part, token.zone), start: token.start, end: token.end } : null
		}
	]
}
