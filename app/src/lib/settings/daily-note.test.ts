import { expect, test } from 'bun:test'
import { DEFAULT_DAILY_FORMAT, dailyNotePath, seesPath } from './daily-note'

// The same cases as DailyNoteTest.kt: the preview must name the note the widget looks for.
test('the vault’s own settings, a folder and Obsidian’s date format', () => {
	expect(dailyNotePath('/Calendar/Notes', 'DD. MMM YYYY', '2026-12-11')).toBe('Calendar/Notes/11. Dec 2026.md')
	expect(dailyNotePath('', DEFAULT_DAILY_FORMAT, '2026-12-11')).toBe('2026-12-11.md')
})

test('the folder is kept as written, even with letters that are date tokens', () => {
	expect(dailyNotePath('Daily Notes', 'YYYY-MM-DD', '2026-12-11')).toBe('Daily Notes/2026-12-11.md')
	expect(dailyNotePath('Dagbog/Monday Mood/', 'YYYY-MM-DD', '2026-12-11')).toBe('Dagbog/Monday Mood/2026-12-11.md')
})

test('every token, bracketed text, and slashes in the format making subfolders', () => {
	expect(dailyNotePath('', 'YY MM M MMM MMMM DD D Do ddd dddd', '2026-12-11')).toBe('26 12 12 Dec December 11 11 11th Fri Friday.md')
	expect(dailyNotePath('Journal', 'YYYY/MM/[Day] DD', '2026-12-11')).toBe('Journal/2026/12/Day 11.md')
	const days = [1, 2, 3, 4, 11, 12, 13, 21, 22].map((d) => dailyNotePath('', 'Do', `2026-12-${String(d).padStart(2, '0')}`).replace('.md', ''))
	expect(days.join(' ')).toBe('1st 2nd 3rd 4th 11th 12th 13th 21st 22nd')
})

test('only notes inside the paired folders are seen; the vault root never is', () => {
	const folders = ['Calendar', 'Journal/']
	expect(seesPath('2026-12-11.md', folders)).toBe(false)
	expect(seesPath('Calendar/Notes/11. Dec 2026.md', folders)).toBe(true)
	expect(seesPath('journal/2026-12-11.md', folders)).toBe(true)
	expect(seesPath('Journals/2026-12-11.md', folders)).toBe(false)
	expect(seesPath('2026-12-11.md', [])).toBe(true)
})
