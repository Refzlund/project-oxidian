import { expect, test } from 'bun:test'
import { DEFAULT_DAILY_PATTERN, dailyNotePath } from './daily-note'

// The same cases as DailyNoteTest.kt: the preview must name the note the widget looks for.
test('the vault’s own pattern, a folder and Obsidian’s date format', () => {
	expect(dailyNotePath('/Calendar/Notes/DD. MMM YYYY', '2026-12-11')).toBe('Calendar/Notes/11. Dec 2026.md')
})

test('Obsidian’s default, and every token', () => {
	expect(dailyNotePath(DEFAULT_DAILY_PATTERN, '2026-12-11')).toBe('2026-12-11.md')
	expect(dailyNotePath('YY MM M MMM MMMM DD D Do ddd dddd', '2026-12-11')).toBe('26 12 12 Dec December 11 11 11th Fri Friday.md')
})

test('bracketed text is kept as written, and ordinals follow English', () => {
	expect(dailyNotePath('Journal/[Day] YYYY-MM-DD', '2026-12-01')).toBe('Journal/Day 2026-12-01.md')
	const days = [1, 2, 3, 4, 11, 12, 13, 21, 22].map((d) => dailyNotePath('Do', `2026-12-${String(d).padStart(2, '0')}`).replace('.md', ''))
	expect(days.join(' ')).toBe('1st 2nd 3rd 4th 11th 12th 13th 21st 22nd')
})
