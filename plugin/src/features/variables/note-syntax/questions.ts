/*
	──────────────────────────────
	   Note maths: questions about dates and units
	──────────────────────────────
	Tahoe Math's questions in words about dates and units, which it rewrote by fixed rules (its `ruleRewrite`;
	Port Tahoe Math extras). Each is the whole calculation, as `words.ts`'s are:

	  when is christmas / what date is Oct 14          the date: 2026-12-25
	  days until Oct 14 / how many days left till Friday    days, as a quantity: 306 d
	  days since Sep 1 / how many days has it been since …  days (a date without a year is the last one)
	  weeks until christmas                            weeks, to a tenth: 1.9 wk
	  days between Oct 1 and christmas                 days, whichever comes first
	  what day is christmas / what weekday was Jan 1   the weekday's name: Friday
	  date in 10 days / what's the date in 3 weeks     the date
	  how many cups in a gallon / feet per mile        the conversion: 16 cup
	  what is 5 km in miles / convert 5 km to mi       the conversion written after the words

	The dates are read by `spoken-dates.ts` (`Oct 14`, `next Friday`, `tomorrow`, holidays, `2026-12-24`) and
	counted from today, as TODAY() is in a note (`volatile.ts` `noteNow`).

	→ KEY: a question is read only as the first token of a text, and only when the WHOLE text is one, with
	  a date or units the readers know: `days to go: 5 + 3` is no question (`go: 5 + 3` is no date), so its
	  line answers `5 + 3`, as before. `findQuery` takes a question only where it starts the line: the last
	  words of a sentence can be a question too (`5 km in mi?` ends in `km in mi`, 1 mi in km), which would
	  answer something the line never asked.
	→ NOTE: Tahoe also took `into` and `as` for a conversion (`5 km into miles`); here a conversion is the
	  units notation's own `in`/`to` (`5 km in mi`), so `what is 2 + 2` is no question (its line answers
	  `2 + 2`, as before) and the words add nothing a conversion doesn't already read.
	→ NOTE: an answer in days is a quantity in `d`, so it converts (`days until christmas` then `in h`
	  isn't a question, but `$wait in h` of a variable holding one works) and saves as its number.
*/

import { dateValue, quantity } from '../../math/value'
import { convertAmount } from '../../math/units/convert'
import { isUnitProblem, parseUnit, type Unit } from '../../math/units/unit'
import { dayNames, weekdayIndex } from '../../sheets/engine/dates'
import { isCellError } from '../../sheets/model'
import type { Node } from '../../sheets/engine/parse'
import type { Result } from '../expression'
import { noteNow } from '../volatile'
import type { NodeEvaluator, Notation, PrefixRule } from './grammar'
import { serialOf, spokenDate, type CalendarDay } from './spoken-dates'
import type { QuestionPart, TokenReader } from './tokens'
import { opName } from './words'

/** One kind of question: the words that ask it, with a group per part, and what it answers. */
interface Question {
	/** Its name in the tree (`opName`): `days until`. */
	readonly ask: string
	/** The question's words; a space stands for any run of spaces, and each group is a part. */
	readonly words: string
	/** Whether the parts are ones it can answer about (a date it reads, units it knows). */
	readonly reads: (parts: readonly string[]) => boolean
	/** Its answer for the parts, `today` being the day it is asked on. */
	readonly answer: (parts: readonly string[], today: CalendarDay) => Result
}

/** A date part's day, or null; `past` reads a date without a year as the last one. */
const dayIn = (words: string, today: CalendarDay, past = false) => spokenDate(words, today, past)

/** The serial of 31 December 9999, the last day a date answer can be. */
const latestSerial = serialOf({ year: 9999, month: 12, day: 31 })

/** A fixed day for checking a part is a date at all (which day it is doesn't matter for that). */
const anyDay: CalendarDay = { year: 2026, month: 1, day: 1 }

/** Whether every part is a date `spoken-dates.ts` reads. */
const allDates = (parts: readonly string[]) => parts.every((part) => dayIn(part, anyDay) !== null)

/** A unit's reading, or null when the words are no unit. */
function unitOf(words: string): Unit | null {
	const unit = parseUnit(words)
	return unit && !isUnitProblem(unit) && unit.parts.length > 0 ? unit : null
}

/** Days from `from` to `to` (negative when `to` came first). */
const daysFrom = (from: CalendarDay, to: CalendarDay) => serialOf(to) - serialOf(from)

/**
 * The answer for one date part, or the error naming it. A part that read when the question was read reads
 * here too: only the day it lands on depends on today.
 */
function withDay(words: string, today: CalendarDay, past: boolean, answer: (day: CalendarDay) => Result): Result {
	const day = dayIn(words, today, past)
	return day ? answer(day) : { error: `Not a date: ${words}` }
}

const questions: readonly Question[] = [
	{
		ask: 'date in',
		words: "(?:what(?:['’]s| is) the date |what date is |date )in (\\d+) (days?|weeks?)",
		reads: () => true,
		answer: ([count, unit], today) => {
			const serial = serialOf(today) + Number(count) * (/^week/i.test(unit) ? 7 : 1)
			// Past year 9999 no calendar answers (as Sheets' DATE refuses it).
			return serial <= latestSerial ? { value: dateValue(serial, 'date') } : { error: `${count} ${unit} from today is past the year 9999` }
		}
	},
	{
		ask: 'when is',
		words: '(?:when|what date) is (?!in \\d)(.+?)(?: this year)?',
		reads: allDates,
		answer: ([date], today) => withDay(date, today, false, (day) => ({ value: dateValue(serialOf(day), 'date') }))
	},
	{
		ask: 'days until',
		words: '(?:how many |number of )?days? (?:are )?(?:left )?(?:until|till|til|to|before) (.+?)',
		reads: allDates,
		answer: ([date], today) => withDay(date, today, false, (day) => ({ value: quantity(daysFrom(today, day), 'd') }))
	},
	{
		ask: 'days since',
		words: '(?:how many |number of )?days? (?:has it been )?since (.+?)',
		reads: allDates,
		answer: ([date], today) => withDay(date, today, true, (day) => ({ value: quantity(daysFrom(day, today), 'd') }))
	},
	{
		ask: 'weeks until',
		words: '(?:how many |number of )?weeks? (?:are )?(?:left )?(?:until|till|to|before) (.+?)',
		reads: allDates,
		answer: ([date], today) => withDay(date, today, false, (day) => ({ value: quantity(Math.round((daysFrom(today, day) / 7) * 10) / 10, 'wk') }))
	},
	{
		ask: 'days between',
		words: '(?:how many )?days? between (.+?) and (.+?)',
		reads: allDates,
		answer: ([first, second], today) => withDay(first, today, false, (a) => withDay(second, today, false, (b) => ({ value: quantity(Math.abs(daysFrom(a, b)), 'd') })))
	},
	{
		// Asked in the past tense, a date without a year is the last one: `what day was Jan 1`.
		ask: 'what day was',
		words: 'what (?:day|weekday)(?: of the week)? was (.+?)',
		reads: allDates,
		answer: ([date], today) => withDay(date, today, true, (day) => ({ value: dayNames[weekdayIndex(serialOf(day))] }))
	},
	{
		ask: 'what day is',
		words: 'what (?:day|weekday)(?: of the week)? (?:is|will be|does) (.+?)(?: (?:fall|land) on)?',
		reads: allDates,
		answer: ([date], today) => withDay(date, today, false, (day) => ({ value: dayNames[weekdayIndex(serialOf(day))] }))
	},
	{
		ask: 'units in',
		words: '(?:how many |number of )?(\\p{L}+) (?:are )?(?:in|per) (?:an? |one )?(\\p{L}+)',
		reads: ([to, from]) => {
			const [target, source] = [unitOf(to), unitOf(from)]
			return target !== null && source !== null && !isCellError(convertAmount(1, source, target))
		},
		answer: ([to, from]) => {
			const [target, source] = [unitOf(to), unitOf(from)]
			if (!target || !source) return { error: `Not units: ${to}, ${from}` }
			const amount = convertAmount(1, source, target)
			return isCellError(amount) ? { error: amount.message ?? amount.error } : { value: quantity(amount, target.text) }
		}
	}
]

/** Each question's words as a sticky pattern that must reach the end of the text (a `?`, `!` or `.` may end it). */
const patterns = questions.map((question) => new RegExp(`${question.words.replace(/ /g, '\\s+')}[?!.]*\\s*$`, 'iuyd'))

/** A question, read whole, only as the first token of a text. */
const questionReader: TokenReader = {
	order: 55,
	read({ text }, at, before) {
		if (before.length > 0) return null
		for (const [i, pattern] of patterns.entries()) {
			pattern.lastIndex = at
			const match = pattern.exec(text)
			if (!match?.indices) continue
			const parts: QuestionPart[] = match.slice(1).map((part, group) => {
				const [start, end] = match.indices?.[group + 1] ?? [at, at]
				return { text: part, start, end }
			})
			if (!questions[i].reads(parts.map((part) => part.text))) continue
			return { kind: 'question', ask: questions[i].ask, parts, start: at, end: text.trimEnd().length }
		}
		return null
	}
}

/** The words before a conversion (`what is 5 km in mi?`, `convert 5 km to mi`): Tahoe's, before a number. */
const conversionWords = /(?:how\s+(?:far|much|long|heavy|big|tall|hot|cold)\s+is|what\s+is|what['’]s|convert)\s+(?=[-\d.$\\])/iuy

/** The conversion's words, only as the first token of a text. */
const conversionReader: TokenReader = {
	order: 56,
	read({ text }, at, before) {
		if (before.length > 0) return null
		conversionWords.lastIndex = at
		return conversionWords.test(text) ? { kind: 'operator', op: opName('what is'), start: at, end: conversionWords.lastIndex } : null
	}
}

/** The `?`, `!` or `.` ending a conversion asked in words, which nothing else reads: one token, at the text's end. */
const askedReader: TokenReader = {
	order: 57,
	read({ text }, at, before) {
		const words = before[0]
		if (words?.kind !== 'operator' || words.op !== opName('what is')) return null
		asked.lastIndex = at
		return asked.test(text) ? { kind: 'punctuation', char: '?', start: at, end: text.trimEnd().length } : null
	}
}

/** A run of `?`, `!` or `.` and then only spaces to the end. */
const asked = /[?!.]+\s*$/y

/** A part as a text node in its place. */
const partNode = (part: QuestionPart): Node => ({ type: 'string', value: part.text, start: part.start, end: part.end })

const prefix: PrefixRule[] = [
	{
		symbol: 'question',
		parse(token) {
			if (token.kind !== 'question') return null
			const operand: Node =
				token.parts.length === 1
					? partNode(token.parts[0])
					: { type: 'array', rows: [token.parts.map(partNode)], start: token.parts[0].start, end: token.parts[token.parts.length - 1].end }
			return { type: 'prefix', op: opName(token.ask), operand, start: token.start, end: token.end }
		}
	},
	{
		// The words, then a conversion and nothing else (`what is 2 + 2` is no question).
		symbol: opName('what is'),
		parse(token, parser) {
			const operand = parser.expression(0)
			if (operand?.type !== 'convert') return null
			const mark = parser.take('?')
			return { type: 'prefix', op: opName('what is'), operand, start: token.start, end: mark?.end ?? operand.end }
		}
	}
]

/** The parts a question's operand holds: one text, or a row of them. */
function partsOf(operand: unknown): string[] {
	if (typeof operand === 'string') return [operand]
	return Array.isArray(operand) ? operand.flat().map(String) : []
}

/** Today, as the note's clock has it (the same moment for the whole evaluation). */
function today(): CalendarDay {
	const now = noteNow()
	return { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() }
}

const evaluators: NodeEvaluator[] = [
	...questions.map(
		(question): NodeEvaluator => ({
			type: 'prefix',
			op: opName(question.ask),
			value: (operand) => question.answer(partsOf(operand), today())
		})
	),
	{ type: 'prefix', op: opName('what is'), value: (operand) => ({ value: operand }) }
]

/** Questions about dates and units, in words. */
export const questionsInWords: Notation = { name: 'questions', readers: [questionReader, conversionReader, askedReader], prefix, evaluators }
