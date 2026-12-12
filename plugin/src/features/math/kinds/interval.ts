/*
	──────────────────────────────
	          Intervals
	──────────────────────────────
	The values between two ends, written as the function call that makes one: `INTERVAL(-2, 2)`, so
	an inserted answer calculates again. An open end is written as two more arguments,
	`INTERVAL(0, 1, TRUE, FALSE)` (the lower end open, the upper closed); both closed leaves them out.
	An end may be ∞: `INTERVAL(2, ∞, FALSE, TRUE)`, written `"∞"` where a formula reads it (`math/infinity.ts`).
*/

import { infiniteValue, infinityWritten, isInfinite } from '../infinity'
import { splitTopLevel } from '../read-list'
import type { TextStyle } from '../text-style'
import { interval, type Interval, type Scalar } from '../value'

/** The text of an interval: `INTERVAL(-2, 2)`, with the open flags only when an end is open. */
export function intervalText(value: Interval, style: TextStyle): string {
	const written = (end: Scalar) => (isInfinite(end) ? infinityWritten(end, style.quotesInfinity === true) : style.scalar(end))
	const ends = [written(value.lo), written(value.hi)]
	if (value.loOpen || value.hiOpen) ends.push(flag(value.loOpen), flag(value.hiOpen))
	return `INTERVAL(${ends.join(', ')})`
}

/** A boolean as a formula writes it. */
const flag = (open: boolean): string => (open ? 'TRUE' : 'FALSE')

/** The call shape `intervalText` writes, any case. */
const callPattern = /^INTERVAL\s*\((.*)\)$/is

/**
 * `INTERVAL(-2, 2)` or `INTERVAL(0, 1, TRUE, FALSE)` back as an interval; null for anything else.
 * @param readEnd - reads one end's exact text, undefined when it can't
 */
export function readInterval(text: string, readEnd: (end: string) => Scalar | undefined): Interval | null {
	const match = callPattern.exec(text.trim())
	const parts = match ? splitTopLevel(match[1]) : null
	if (!parts || (parts.length !== 2 && parts.length !== 4)) return null
	const lo = readInfinite(parts[0]) ?? readEnd(parts[0])
	const hi = readInfinite(parts[1]) ?? readEnd(parts[1])
	if (lo === undefined || hi === undefined) return null
	if (parts.length === 2) return interval(lo, hi)
	const loOpen = readFlag(parts[2])
	const hiOpen = readFlag(parts[3])
	return loOpen === null || hiOpen === null ? null : interval(lo, hi, loOpen, hiOpen)
}

/** An end written as ∞ (`∞`, `-∞`, or quoted as a formula writes it), as ±Infinity; null for anything else. */
function readInfinite(text: string): number | null {
	const unquoted = /^"(.*)"$/s.exec(text.trim())
	return infiniteValue(unquoted ? unquoted[1] : text)
}

/** `TRUE` / `FALSE` (any case) as a boolean; null for anything else. */
function readFlag(text: string): boolean | null {
	const upper = text.toUpperCase()
	return upper === 'TRUE' ? true : upper === 'FALSE' ? false : null
}
