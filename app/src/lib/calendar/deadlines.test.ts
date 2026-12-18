import { describe, expect, test } from 'bun:test'
import { DEFAULT_SETTINGS, toInstant } from '@oxidian/calendar'
import { deadlineOfPlaced, deadlinesByFile, deadlineWords, overdueBanner, taskCount } from './deadlines'
import { entriesOf, occurrencesIn } from './entries'

const Z = 'Europe/Copenhagen'
// Wednesday 16 December 2026, 12:00.
const NOW = toInstant('2026-12-16', 12 * 60, Z)
const entryOf = (properties: Record<string, unknown>, fileId = 'f1') => entriesOf([{ fileId, path: `Calendar/${fileId}.md`, properties }], DEFAULT_SETTINGS)[0]
const stateOf = (properties: Record<string, unknown>) => deadlinesByFile([entryOf(properties)], NOW, Z).get('f1')!

describe('deadlines on the phone', () => {
	test('only present, unfinished deadlines are listed, by file id', () => {
		const entries = [entryOf({ Start: '2026-12-18', Deadline: 7 }, 'soon'), entryOf({ Start: '2027-03-01', Deadline: 7 }, 'later'), entryOf({ Start: '2026-12-17', Deadline: 7, Done: true }, 'done'), entryOf({ Start: '2026-12-17' }, 'plain')]
		expect([...deadlinesByFile(entries, NOW, Z).keys()]).toEqual(['soon'])
	})

	test('the tag goes on the due occurrence only, never on another repetition', () => {
		const entry = entryOf({ Start: '2026-12-10', Repeat: 'every week', Deadline: 7 })
		const byFile = deadlinesByFile([entry], NOW, Z)
		const placed = occurrencesIn([entry], '2026-12-14', '2026-12-31', Z)
		expect(placed.filter((p) => deadlineOfPlaced(byFile, p)).map((p) => p.occ.start)).toEqual(['2026-12-17'])
	})

	test('worded as the desktop words it, in the phone\'s date style', () => {
		expect(deadlineWords(stateOf({ Start: '2026-12-18', Deadline: 17 }), Z, 2026)).toEqual({ line: 'In 2 days · Fri, Dec 18', ring: '2d', leadUp: 'Lead-up Tue, Dec 1 → Fri, Dec 18', used: '91% used' })
		expect(deadlineWords(stateOf({ Start: '2026-12-17', Deadline: 7 }), Z, 2026).line).toBe('Tomorrow · Thu, Dec 17')
		expect(deadlineWords(stateOf({ Start: '2026-12-16', Deadline: 7 }), Z, 2026)).toMatchObject({ line: 'Today · Wed, Dec 16', ring: 'Today' })
		expect(deadlineWords(stateOf({ Start: '2026-12-14', Deadline: 7 }), Z, 2026)).toMatchObject({ line: '2 days late · was due Mon, Dec 14', ring: '2d' })
		expect(deadlineWords(stateOf({ Start: '2027-01-05', Deadline: 30 }), Z, 2026).line).toBe('In 20 days · Tue, Jan 5, 2027')
	})

	test('an overdue one-day entry opens with the banner; anything else has none', () => {
		expect(overdueBanner(stateOf({ Start: '2026-12-14', Deadline: 7 }), Z, 2026)).toEqual({ late: '2d late', due: 'Was due Mon, Dec 14', leadUp: 'The lead-up started Mon, Dec 7' })
		expect(overdueBanner(stateOf({ Start: '2026-12-18', Deadline: 7 }), Z, 2026)).toBeNull()
		expect(overdueBanner(null, Z, 2026)).toBeNull()
	})

	test("to-dos are counted from the note's text as the server counts them", () => {
		expect(taskCount('---\nStart: 2026-12-18\n---\n- [x] Draft\n- [ ] Send\n* [X] Print\n```\n- [ ] not a task\n```')).toEqual({ done: 2, total: 3 })
		expect(taskCount('No tasks here')).toBeNull()
		expect(taskCount(undefined)).toBeNull()
	})
})
