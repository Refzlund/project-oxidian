/*
	──────────────────────────────
	   Time zones
	──────────────────────────────
	The zones a note may name after a time (`15:00 CET in PST`, [[Unit conversions]]) and the clock
	arithmetic between them. The rules (offsets and daylight saving, past and future) are the platform's
	own `Intl` data: no library and no table of offsets here, so a zone's rule changes arrive with Obsidian.

	→ KEY: an abbreviation names its REGION's clock, not a fixed offset: `CET` is the time in Paris and
	  `PST` the time in Los Angeles, whichever half of the year the date is in, as people write them. So
	  `15:00 CET` on a July date is 15:00 CEST, and an answer is labelled with the abbreviation right for its
	  own date (`06:00 PDT`). A fixed offset is written `UTC+2` or `UTC-5:30`.
	→ KEY: an abbreviation is read only in capitals (`est` and `art` are words), and only those listed
	  here; none of them is a unit's name (`PT` is the pint and `CT` the carat, so neither is a zone).
	→ NOTE: a time with no date is on today's date in its own zone, so its answer follows today's daylight
	  saving; write the date (`2026-07-01 15:00 CET in PST`) for another day's.
	→ GOTCHA: a wall-clock time that doesn't exist (in the hour skipped in spring) is read as the time an
	  hour later, and one that happens twice (in the hour repeated in autumn) as the first of the two, as
	  JavaScript's Temporal does by default ("compatible").
*/

import { dateSerial } from '../../sheets/engine/dates'
import { dateValue, type DateValue } from '../value'

/** A zone a note names. */
export interface Zone {
	/** The zone in `Intl`'s own spelling (`America/Los_Angeles`); null for a fixed offset. */
	readonly region: string | null
	/** For a fixed offset: minutes east of UTC. Unused for a region. */
	readonly offset: number
	/** For a region read from its abbreviation: its standard and its daylight-saving abbreviation, to label a time. */
	readonly names: readonly [standard: string, daylight: string] | null
	/** The zone as written, in the spelling an answer shows and the file saves (`PST`, `Europe/Copenhagen`, `UTC+5:30`). */
	readonly text: string
	/** How the name was read, for the answer's hover, when that isn't obvious (`CST` is US Central time). */
	readonly note: string | null
}

/**
 * The abbreviations read as a region: the region, its standard and daylight abbreviations, and a note where
 * the abbreviation has another common meaning. Each abbreviation of a pair names the same region.
 */
const regions: readonly (readonly [region: string, standard: string, daylight: string, note?: string])[] = [
	['Europe/London', 'GMT', 'BST', 'BST is read as British time'],
	['Europe/Lisbon', 'WET', 'WEST'],
	['Europe/Paris', 'CET', 'CEST'],
	['Europe/Athens', 'EET', 'EEST'],
	['Europe/Moscow', 'MSK', 'MSK'],
	['Asia/Kolkata', 'IST', 'IST', "IST is read as India's time; for Ireland's write Europe/Dublin, for Israel's Asia/Jerusalem"],
	['Asia/Singapore', 'SGT', 'SGT'],
	['Asia/Hong_Kong', 'HKT', 'HKT'],
	['Asia/Seoul', 'KST', 'KST'],
	['Asia/Tokyo', 'JST', 'JST'],
	['Australia/Perth', 'AWST', 'AWST'],
	['Australia/Adelaide', 'ACST', 'ACDT'],
	['Australia/Sydney', 'AEST', 'AEDT'],
	['Pacific/Auckland', 'NZST', 'NZDT'],
	['Pacific/Honolulu', 'HST', 'HST'],
	['America/Anchorage', 'AKST', 'AKDT'],
	['America/Los_Angeles', 'PST', 'PDT'],
	['America/Denver', 'MST', 'MDT'],
	['America/Chicago', 'CST', 'CDT', "CST is read as US Central time; for China's write Asia/Shanghai"],
	['America/New_York', 'EST', 'EDT'],
	['America/Halifax', 'AST', 'ADT', "AST is read as Atlantic time; for Arabia's write Asia/Riyadh"],
	['America/St_Johns', 'NST', 'NDT'],
	['America/Sao_Paulo', 'BRT', 'BRT']
]

/** Every abbreviation read as a zone, to its zone. `GMT` and `UTC` are fixed offsets, not London's clock. */
const abbreviations: ReadonlyMap<string, Zone> = new Map([
	...regions.flatMap(([region, standard, daylight, note]) => {
		const names = [standard, daylight] as const
		return [...new Set(names)].map((text): [string, Zone] => [text, { region, offset: 0, names, text, note: note ?? null }])
	}),
	...['UTC', 'GMT'].map((text): [string, Zone] => [text, { region: null, offset: 0, names: null, text, note: null }])
])

/** A fixed offset: `UTC+2`, `GMT-5:30`, `UTC+05:30` (sign, hours to 14, optional minutes). */
const offsetPattern = /(UTC|GMT)([+-])(\d{1,2})(?::(\d{2}))?/y

/** A zone's `Intl` name: `Europe/Copenhagen`, `America/Argentina/Buenos_Aires`, `Etc/GMT+5`. */
const regionPattern = /[A-Za-z]+(?:\/[A-Za-z0-9_+-]+)+/y

/** What may not follow a zone's name: a letter, digit or `_` would make it part of a longer word. */
const wordGoesOn = /[\p{L}\p{N}_]/u

/**
 * The zone named at `at` in `text`, and where its name ends; null when none is (or the name runs on into
 * a longer word).
 */
export function readZoneAt(text: string, at: number): { zone: Zone; end: number } | null {
	const offset = offsetAt(text, at)
	// An offset out of range (`UTC+15`) is no zone at all, not `UTC` followed by `+15`.
	if (offset === 'out of range') return null
	const read = offset ?? regionAt(text, at) ?? abbreviationAt(text, at)
	return read && !wordGoesOn.test(text[read.end] ?? '') ? read : null
}

/** The zone a whole text names (`PST`, `Europe/Copenhagen`, `UTC+2`), or null. */
export function zoneNamed(text: string): Zone | null {
	const read = readZoneAt(text, 0)
	return read && read.end === text.length ? read.zone : null
}

/** A fixed offset at `at`; null when none is written there, `out of range` when one is but no clock has it (`UTC+15`). */
function offsetAt(text: string, at: number): { zone: Zone; end: number } | 'out of range' | null {
	offsetPattern.lastIndex = at
	const match = offsetPattern.exec(text)
	if (!match) return null
	const hours = Number(match[3])
	const minutes = Number(match[4] ?? 0)
	if (hours > 14 || minutes > 59) return 'out of range'
	const sign = match[2] === '-' ? -1 : 1
	const written = `UTC${match[2]}${hours}${minutes ? `:${String(minutes).padStart(2, '0')}` : ''}`
	return { zone: { region: null, offset: sign * (hours * 60 + minutes), names: null, text: written, note: null }, end: offsetPattern.lastIndex }
}

/** A zone's `Intl` name at `at`, spelled as `knownRegion` says; null when `Intl` doesn't know it. */
function regionAt(text: string, at: number): { zone: Zone; end: number } | null {
	regionPattern.lastIndex = at
	const match = regionPattern.exec(text)
	const region = match && knownRegion(match[0])
	return region ? { zone: { region, offset: 0, names: null, text: region, note: null }, end: regionPattern.lastIndex } : null
}

/** A listed abbreviation at `at`, in capitals. */
function abbreviationAt(text: string, at: number): { zone: Zone; end: number } | null {
	const word = /[A-Z]+/y
	word.lastIndex = at
	const match = word.exec(text)
	const zone = match && abbreviations.get(match[0])
	return zone ? { zone, end: word.lastIndex } : null
}

/** `Intl`'s formatter for each region, made once: making one costs far more than using it. */
const formatters = new Map<string, Intl.DateTimeFormat>()

/** The formatter that writes a region's wall clock, numbers only, 24-hour. */
function formatterOf(region: string): Intl.DateTimeFormat {
	let formatter = formatters.get(region)
	if (!formatter) {
		formatter = new Intl.DateTimeFormat('en-US', {
			timeZone: region,
			hourCycle: 'h23',
			year: 'numeric',
			month: 'numeric',
			day: 'numeric',
			hour: 'numeric',
			minute: 'numeric',
			second: 'numeric'
		})
		formatters.set(region, formatter)
	}
	return formatter
}

/**
 * A region's name as the file keeps it, or null when `Intl` has no such zone: `Intl`'s spelling when that is the
 * name written in another letter case (`europe/copenhagen` is `Europe/Copenhagen`), else the name as written.
 *
 * → GOTCHA: engines differ in what they resolve an alias to. V8 (desktop, Android) turns `Europe/Kyiv` into
 *   `Europe/Kiev` and `Asia/Kolkata` into `Asia/Calcutta`; JavaScriptCore (iOS) keeps them. Taking the resolved
 *   name would save a different text on each device, so only a change of case is taken from it.
 */
function knownRegion(name: string): string | null {
	try {
		const resolved = formatterOf(name).resolvedOptions().timeZone
		return resolved.toLowerCase() === name.toLowerCase() ? resolved : name
	} catch (error) {
		// Intl's one answer to a name it doesn't know; the name is then simply not a zone.
		if (error instanceof RangeError) return null
		throw error
	}
}

/** Milliseconds in a day and a minute. */
const dayMs = 86_400_000
const minuteMs = 60_000

/** The serial of 1970-01-01, where `Date`'s milliseconds start. */
const unixEpochSerial = dateSerial(1970, 1, 1)

/** A UTC moment in milliseconds as a Sheets serial, and back. */
const serialOf = (ms: number): number => ms / dayMs + unixEpochSerial
const msOf = (serial: number): number => Math.round((serial - unixEpochSerial) * dayMs)

/** Minutes a zone's clock is ahead of UTC at a moment (`ms`, UTC). */
export function offsetMinutes(zone: Zone, ms: number): number {
	if (zone.region === null) return zone.offset
	const whole = Math.floor(ms / 1000) * 1000
	const parts: Record<string, number> = {}
	for (const part of formatterOf(zone.region).formatToParts(whole)) if (part.type !== 'literal') parts[part.type] = Number(part.value)
	const wall = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second)
	return Math.round((wall - whole) / minuteMs)
}

/**
 * The UTC moment a zone's clock shows a wall time at (both in milliseconds, the wall time counted as if it
 * were UTC). A time skipped in spring is read an hour later, one repeated in autumn as the first (see the
 * header).
 */
function momentOfWall(zone: Zone, wall: number): number {
	const before = offsetMinutes(zone, wall - dayMs)
	const after = offsetMinutes(zone, wall + dayMs)
	// The two offsets a day either side; at most one change of offset lies between them.
	const fits = [before, after].filter((offset) => offsetMinutes(zone, wall - offset * minuteMs) === offset)
	// Repeated: the larger offset is the earlier moment. Skipped: none fits, and the offset before moves it on.
	const offset = fits.length > 0 ? Math.max(...fits) : before
	return wall - offset * minuteMs
}

/**
 * The wall time (as if UTC, in milliseconds) a zoned date value means.
 * @param day - the whole-day serial a time alone is on; today's date in its zone when not given
 */
function wallOf(value: DateValue, zone: Zone, now: number, day = todayIn(zone, now)): number {
	return msOf(value.part === 'time' ? day + value.serial : value.serial)
}

/** Today's date in a zone's clock, as a whole-day serial. */
function todayIn(zone: Zone, now: number): number {
	return Math.floor(serialOf(now + offsetMinutes(zone, now) * minuteMs))
}

/**
 * Today's date in the clock of a zoned date value's zone, as a whole-day serial: the day a time alone means.
 * Null when it has no zone, or one this device doesn't know.
 */
export function todayInZoneOf(value: DateValue, now: number): number | null {
	const zone = zoneOf(value)
	return zone ? todayIn(zone, now) : null
}

/** The zone of a date value, or null when it has none or this device's `Intl` doesn't know it. */
function zoneOf(value: DateValue): Zone | null {
	return value.zone === undefined ? null : zoneNamed(value.zone)
}

/** The label of a zone at a moment: a region read from an abbreviation by its season (`PST` or `PDT`), else the zone as written. */
function labelAt(zone: Zone, ms: number): string {
	if (!zone.names) return zone.text
	const year = new Date(ms).getUTCFullYear()
	const standard = Math.min(offsetMinutes(zone, Date.UTC(year, 0, 1)), offsetMinutes(zone, Date.UTC(year, 6, 1)))
	return offsetMinutes(zone, ms) > standard ? zone.names[1] : zone.names[0]
}

/**
 * The UTC moment a zoned date value means, in milliseconds; null when it has no zone, or one this device doesn't know.
 * @param now - the moment it is now, which gives a time alone today's date in its zone
 * @param day - the whole-day serial to put a time alone on instead (the other side's date, in a difference)
 */
export function momentOf(value: DateValue, now: number, day?: number): number | null {
	const zone = zoneOf(value)
	return zone ? momentOfWall(zone, wallOf(value, zone, now, day ?? todayIn(zone, now))) : null
}

/**
 * A zoned date value as the clock of another zone shows the same moment. A time alone stays a time alone
 * when the other zone's clock is on the same date, and becomes a date and time when it isn't, so the day
 * it moved to is shown.
 * @param value - a date value with a zone (`zone`), which `momentOf` can read
 * @param now - the moment it is now, which gives a time alone its date
 * @returns the value in `target`'s clock, labelled for its date (`06:00 PDT`); null when `value` has no zone
 */
export function inZone(value: DateValue, target: Zone, now: number): DateValue | null {
	const zone = zoneOf(value)
	if (!zone) return null
	const wall = wallOf(value, zone, now)
	const moment = momentOfWall(zone, wall)
	const there = moment + offsetMinutes(target, moment) * minuteMs
	const label = labelAt(target, moment)
	const sameDay = Math.floor(there / dayMs) === Math.floor(wall / dayMs)
	if (value.part === 'time' && sameDay) return dateValue((there - Math.floor(there / dayMs) * dayMs) / dayMs, 'time', label)
	return dateValue(serialOf(there), 'datetime', label)
}
