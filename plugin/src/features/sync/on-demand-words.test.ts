import { describe, expect, test } from 'bun:test'
import { LIMITS } from '@oxidian/protocol'
import { downloadedNotice, marksCss, quietLabel, QUIET_DAY_CHOICES, writtenIntoStandIn } from './on-demand-words'

describe('on demand marks', () => {
	test('no placeholders, no stylesheet', () => {
		expect(marksCss([])).toBe('')
	})

	test('each placeholder is selected by its path in both file lists', () => {
		const css = marksCss(['Library/Dune.md'])
		expect(css).toContain('.nav-file-title[data-path="Library/Dune.md"] .nav-file-title-content::after')
		expect(css).toContain('.nn-file[data-path="Library/Dune.md"] .nn-file-name::before')
		// One rule for the colour and one per list for the cloud, however many files.
		expect(css.split('\n').filter((l) => l.includes('{')).length).toBe(3)
	})

	test("another person's file name can't end the selector: quotes, backslashes and line breaks are hex-escaped", () => {
		const css = marksCss(['Odd "name"\\x.png', 'x\r] {} body{background:red} .a[b="', 'y\f\n.png'])
		expect(css).toContain('[data-path="Odd \\22 name\\22 \\5c x.png"]')
		for (const raw of ['\r', '\f', '"name"', 'body{']) expect(css).not.toContain(raw)
		// The only line breaks are the ones between selectors and rules.
		expect(css.split('\n').every((l) => l.startsWith('.nav-file-title') || l.startsWith('.nn-file'))).toBe(true)
	})
})

describe('on demand words', () => {
	test('quiet-period choices stay within what the engine takes', () => {
		expect(QUIET_DAY_CHOICES.every((d) => d >= 0 && d <= LIMITS.demandDaysMax)).toBe(true)
		expect(QUIET_DAY_CHOICES).toContain(LIMITS.demandDays)
		expect(quietLabel(0)).toBe('Never')
		expect(quietLabel(1)).toBe('After 1 day')
		expect(quietLabel(7)).toBe('After 7 days')
	})

	test('something written into a file that is not downloaded: which file, and where it is kept', () => {
		const text = writtenIntoStandIn('Logs/run.log', '.oxidian/unsaved/Logs/run 2.log')
		expect(text).toStartWith('Sync: something was written to Logs/run.log ')
		expect(text).not.toContain('downloaded now')
		// (One that only waits for Wi-Fi was never on demand.)
		expect(text).not.toContain('on demand')
		expect(text).toEndWith(' kept in .oxidian/unsaved/Logs/run 2.log.')
	})

	test('download notices', () => {
		expect(downloadedNotice('Library', 3, 0)).toBe('Library: downloaded 3 files.')
		expect(downloadedNotice('Library', 1, 2)).toBe("Library: downloaded 1 file. 2 files couldn't be downloaded yet; try again once you're online.")
		expect(downloadedNotice('Library', 0, 0)).toBe('Library: everything is already on this device.')
	})
})
