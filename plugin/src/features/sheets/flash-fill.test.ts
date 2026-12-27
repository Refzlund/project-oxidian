/*
	Flash Fill's engine, case by case. Most cases give one example on the first row and assert
	what the other rows get, since that is what tells one learnt program from another: a test that
	only checked the example row would pass for any program that fits it. `describe` is asserted
	where the program itself is the point (which of several fitting programs won).
*/

import { describe, expect, test } from 'bun:test'
import { flashFill, suggestFlashFill } from './flash-fill'
import { runProgram } from './flash-fill-program'

/** One source column, one row per cell. */
const column = (...cells: string[]) => cells.map((cell) => [cell])

/** Flash Fill with the examples as a row → text record. */
const fill = (sources: string[][], examples: Record<number, string>) => flashFill(sources, new Map(Object.entries(examples).map(([row, text]) => [Number(row), text])))

/** The outputs, or null when nothing was learnt. */
const outputs = (sources: string[][], examples: Record<number, string>) => fill(sources, examples)?.outputs ?? null

/** The owner's sample: Excel's "Messy data" column. */
const messy = column('Priyanka Opera 3/7/1982', 'Amitabh Watchman 14/1/1963', 'Shah Rukh Don 10/12/1978')

describe("the owner's sample (Excel's Messy data column)", () => {
	test('First name, from one example', () => {
		const result = fill(messy, { 0: 'Priyanka' })
		expect(result?.outputs).toEqual(['Priyanka', 'Amitabh', 'Shah'])
		expect(result?.describe).toBe('the 1st word of column 1')
	})

	test('Last name, from one example: the last run of letters, so Shah Rukh Don gets Don', () => {
		const result = fill(messy, { 0: 'Opera' })
		expect(result?.outputs).toEqual(['Opera', 'Watchman', 'Don'])
		expect(result?.describe).toBe('the last run of letters of column 1')
	})

	test('Last name, with a second example: Rukh Don keeps both of his, Rukh alone takes the 2nd word', () => {
		const both = fill(messy, { 0: 'Opera', 2: 'Rukh Don' })
		expect(both?.outputs).toEqual(['Opera', 'Watchman', 'Rukh Don'])
		expect(both?.describe).toBe('column 1 from after the 1st space to the end of the last run of letters')

		const second = fill(messy, { 0: 'Opera', 2: 'Rukh' })
		expect(second?.outputs).toEqual(['Opera', 'Watchman', 'Rukh'])
		expect(second?.describe).toBe('the 2nd word of column 1')
	})

	test('Birth date, from one example, is read as written', () => {
		expect(outputs(messy, { 0: '3/7/1982' })).toEqual(['3/7/1982', '14/1/1963', '10/12/1978'])
	})
})

describe('taking parts out of a text', () => {
	test('the first name, also when a row starts with spaces', () => {
		expect(outputs(column('Ada Lovelace', 'Alan Mathison Turing', '  Grace Hopper'), { 0: 'Ada' })).toEqual(['Ada', 'Alan', 'Grace'])
	})

	test('the last word', () => {
		expect(outputs(column('Ada King Lovelace', 'Alan Turing', 'Hopper'), { 0: 'Lovelace' })).toEqual(['Lovelace', 'Turing', 'Hopper'])
	})

	test('a word beats a run of letters at the same place, so a hyphenated name stays whole', () => {
		expect(outputs(column('Ada Lovelace', 'Mary Smith-Jones'), { 0: 'Lovelace' })).toEqual(['Lovelace', 'Smith-Jones'])
	})

	test('the middle word: the 2nd word, counted from the start, and a row with one word gets nothing', () => {
		const result = fill(column('a b c', 'John Ronald Tolkien', 'w x y z', 'solo'), { 1: 'Ronald' })
		expect(result?.outputs).toEqual(['b', 'Ronald', 'x', null])
		expect(result?.describe).toBe('the 2nd word of column 1')
	})

	test('the text between two marks', () => {
		const result = fill(column('a (b) c', 'x (yy zz) w', 'no brackets'), { 0: 'b' })
		expect(result?.outputs).toEqual(['b', 'yy zz', null])
		expect(result?.describe).toBe('column 1 from after the 1st "(" to before the 1st ")"')
	})

	test('initials, bare and with full stops', () => {
		expect(outputs(messy, { 0: 'PO' })).toEqual(['PO', 'AW', 'SRD'])
		expect(outputs(messy, { 0: 'P. O.' })).toEqual(['P. O.', 'A. W.', 'S. R. D.'])
	})

	test('the domain of an email address', () => {
		expect(outputs(column('ada@example.com', 'alan@turing.org.uk', 'not an address'), { 0: 'example.com' })).toEqual(['example.com', 'turing.org.uk', null])
	})

	test('the file extension: after the last full stop', () => {
		const result = fill(column('report.final.pdf', 'archive.tar.gz', 'README', 'track.mp3'), { 0: 'pdf' })
		expect(result?.outputs).toEqual(['pdf', 'gz', null, 'mp3'])
		expect(result?.describe).toBe('column 1 from after the last "." to the end')
	})

	test('the first letters of a word', () => {
		expect(outputs(column('January 2020', 'February 2021', 'May 2022'), { 0: 'Jan' })).toEqual(['Jan', 'Feb', 'May'])
	})

	test('the letters and digits of a code, however many parts it has', () => {
		const result = fill(column('AB-12', 'XY-34-ZW', 'Q/7'), { 0: 'AB12' })
		expect(result?.outputs).toEqual(['AB12', 'XY34ZW', 'Q7'])
		expect(result?.describe).toBe('the letters and digits of column 1')
	})

	test('only the digits of a phone number', () => {
		const result = fill(column('+45 12 34 56 78', '+1 (555) 123-4567', 'no number'), { 0: '4512345678' })
		expect(result?.outputs).toEqual(['4512345678', '15551234567', null])
		expect(result?.describe).toBe('the digits of column 1')
	})
})

describe('joining and constants', () => {
	test('Last, First from First Last', () => {
		const result = fill(column('Priyanka Opera', 'Amitabh Watchman', 'Shah Rukh Don'), { 0: 'Opera, Priyanka' })
		expect(result?.outputs).toEqual(['Opera, Priyanka', 'Watchman, Amitabh', 'Don, Shah'])
		expect(result?.describe).toBe('the last word of column 1 + ", " + the 1st word of column 1')
	})

	test('two columns joined with new text between them', () => {
		const sources = [
			['Ada', 'Lovelace'],
			['Alan', 'Turing'],
			['Grace', '']
		]
		const result = fill(sources, { 0: 'Lovelace, Ada' })
		expect(result?.outputs).toEqual(['Lovelace, Ada', 'Turing, Alan', null])
		expect(result?.describe).toBe('column 2 + ", " + column 1')
		expect(fill(sources, { 0: 'Ada Lovelace' })?.outputs).toEqual(['Ada Lovelace', 'Alan Turing', null])
	})

	test('an address built around the name, with text no row holds, from one example', () => {
		const names = column('Ada Lovelace', 'Alan Turing', 'Grace Hopper')
		const result = fill(names, { 0: 'ada.lovelace@company.com' })
		expect(result?.outputs).toEqual(['ada.lovelace@company.com', 'alan.turing@company.com', 'grace.hopper@company.com'])
		expect(result?.describe).toBe('each word of column 1, joined by ".", in lower case + "@company.com"')
	})

	test('a word two examples share is still read from the source when it can be', () => {
		expect(outputs(column('Ada Lovelace', 'Ada King', 'Alan Turing'), { 0: 'Lovelace, Ada', 1: 'King, Ada' })).toEqual(['Lovelace, Ada', 'King, Ada', 'Turing, Alan'])
	})

	test('Last, initial from one example: the initial is read, not typed in as text', () => {
		expect(outputs(messy, { 0: 'Opera, P.' })).toEqual(['Opera, P.', 'Watchman, A.', 'Don, S.'])
	})

	test('when two columns hold the same piece, it is read from the column the atom before read', () => {
		const sources = [
			['Priyanka X', 'Priyanka Opera'],
			['Amitabh Y', 'Rahul Watchman']
		]
		expect(outputs(sources, { 0: 'Opera Priyanka' })).toEqual(['Opera Priyanka', 'Watchman Rahul'])
	})
})

describe('changing case', () => {
	test('upper, lower and title case', () => {
		const names = column('priyanka opera', 'AMITABH WATCHMAN', 'shah rukh DON')
		expect(outputs(names, { 0: 'PRIYANKA OPERA' })).toEqual(['PRIYANKA OPERA', 'AMITABH WATCHMAN', 'SHAH RUKH DON'])
		expect(outputs(names, { 1: 'amitabh watchman' })).toEqual(['priyanka opera', 'amitabh watchman', 'shah rukh don'])
		expect(outputs(names, { 0: 'Priyanka Opera' })).toEqual(['Priyanka Opera', 'Amitabh Watchman', 'Shah Rukh Don'])
	})

	test('a case change on a piece', () => {
		expect(outputs(column('priyanka opera', 'amitabh watchman'), { 0: 'OPERA' })).toEqual(['OPERA', 'WATCHMAN'])
	})

	test('a piece already in the case typed is copied as it is, not re-cased', () => {
		expect(outputs(column('PRIYANKA OPERA', 'amitabh watchman'), { 0: 'PRIYANKA' })).toEqual(['PRIYANKA', 'amitabh'])
	})
})

describe('dates', () => {
	test('3/7/1982 → 1982-07-03 from one example, read day first because the example says so', () => {
		const result = fill(messy, { 0: '1982-07-03' })
		expect(result?.outputs).toEqual(['1982-07-03', '1963-01-14', '1978-12-10'])
		expect(result?.describe).toBe('the 1st date in column 1 (read day first) as YYYY-MM-DD')
	})

	test('an example that can only be month first reads every row month first', () => {
		expect(outputs(column('12/25/1990', '4/5/1990'), { 0: '1990-12-25' })).toEqual(['1990-12-25', '1990-04-05'])
	})

	test("an example that can't tell (3/3) takes the order the column's own dates show", () => {
		expect(outputs(column('3/3/1982', '4/5/1990', '25/12/1990'), { 0: '1982-03-03' })).toEqual(['1982-03-03', '1990-05-04', '1990-12-25'])
		expect(outputs(column('3/3/1982', '4/5/1990', '12/25/1990'), { 0: '1982-03-03' })).toEqual(['1982-03-03', '1990-04-05', '1990-12-25'])
	})

	test("an example that can't tell 07 from 7 pads; a second example un-pads", () => {
		const dates = column('10/12/1978', '3/7/1982', '14/1/1963')
		expect(outputs(dates, { 0: '1978-12-10' })).toEqual(['1978-12-10', '1982-07-03', '1963-01-14'])
		expect(outputs(dates, { 0: '10.12.1978', 1: '3.7.1982' })).toEqual(['10.12.1978', '3.7.1982', '14.1.1963'])
	})

	test('month names, English and Danish', () => {
		expect(outputs(messy, { 0: 'July 3, 1982' })).toEqual(['July 3, 1982', 'January 14, 1963', 'December 10, 1978'])
		expect(outputs(messy, { 0: '3. juli 1982' })).toEqual(['3. juli 1982', '14. januar 1963', '10. december 1978'])
		expect(outputs(column('3 July 1982', '14 Jan 1963'), { 0: '1982-07-03' })).toEqual(['1982-07-03', '1963-01-14'])
	})
})

describe('numbers', () => {
	test("zero-padding keeps a row's decimals rather than rounding them", () => {
		expect(outputs(column('7', '12', '3.5'), { 0: '007' })).toEqual(['007', '012', '003.5'])
	})

	test('decimal mark, thousands and fixed decimals', () => {
		expect(outputs(column('1234.5', '7', '1000000'), { 0: '1.234,50' })).toEqual(['1.234,50', '7,00', '1.000.000,00'])
	})
})

describe('ambiguity and failure', () => {
	test('a second example that the simplest program gets wrong forces the next simplest', () => {
		expect(outputs(messy, { 0: 'Opera' })).toEqual(['Opera', 'Watchman', 'Don'])
		expect(outputs(messy, { 0: 'Opera', 2: 'Rukh' })).toEqual(['Opera', 'Watchman', 'Rukh'])
	})

	test('no program fits: null', () => {
		expect(fill(column('Ada Lovelace', 'Alan Turing'), { 0: 'Qz' })).toBeNull()
		expect(fill(column('Ada Lovelace', 'Alan Turing'), { 0: 'Ada', 1: 'Turing' })).toBeNull()
	})

	test('rows the program cannot read, and rows with no source text, are null', () => {
		expect(outputs(column('a (b) c', '', 'plain', 'x (y) z'), { 0: 'b' })).toEqual(['b', null, null, 'y'])
	})

	test('fixed text is not a pattern: no program reads nothing, however many examples agree', () => {
		const names = column('Ada', 'Alan', 'Grace')
		expect(fill(names, { 0: 'Yes' })).toBeNull()
		expect(fill(names, { 0: 'Yes', 1: 'Yes' })).toBeNull()
		// Punctuation may be fixed text, so only "reads a source cell" refuses a placeholder dash.
		expect(fill(names, { 0: '-' })).toBeNull()
		expect(fill(names, { 0: '-', 1: '-' })).toBeNull()
	})

	test('one example of fixed text plus a letter that happens to be in the row is no pattern (Done → Donx)', () => {
		const items = column('Apple pie', 'Box of tea', 'Cow')
		expect(fill(items, { 0: 'Done' })).toBeNull()
		expect(fill(items, { 0: 'Done', 1: 'Done' })).toBeNull()
	})

	test('one example may fix whole words only, never letters glued to a read piece; two differing examples confirm any fixed text', () => {
		const years = column('2023', '2024', '1999')
		expect(fill(years, { 0: 'FY2023' })).toBeNull()
		expect(outputs(years, { 0: 'FY 2023' })).toEqual(['FY 2023', 'FY 2024', 'FY 1999'])
		expect(outputs(years, { 0: 'FY2023', 1: 'FY2024' })).toEqual(['FY2023', 'FY2024', 'FY1999'])

		// The same with the fixed word after the read piece.
		const weights = column('12', '7', '30')
		expect(fill(weights, { 0: '12kg' })).toBeNull()
		expect(outputs(weights, { 0: '12 kg' })).toEqual(['12 kg', '7 kg', '30 kg'])
		expect(outputs(weights, { 0: '12kg', 1: '7kg' })).toEqual(['12kg', '7kg', '30kg'])
	})

	test('no example, or only empty ones: null', () => {
		expect(fill(messy, {})).toBeNull()
		expect(fill(messy, { 0: '' })).toBeNull()
	})

	test('the program runs on rows added later', () => {
		const program = fill(messy, { 0: 'Opera, Priyanka' })?.program
		expect(program && runProgram(program, ['Ada Lovelace 10/12/1815'])).toBe('Lovelace, Ada')
	})
})

describe('Unicode letters', () => {
	const danes = column('Søren Kierkegaard', 'Ærø Åsbjørn Ødegård', 'Karen Blixen')

	test('æ, ø and å count as letters', () => {
		expect(outputs(danes, { 0: 'Søren' })).toEqual(['Søren', 'Ærø', 'Karen'])
		expect(outputs(danes, { 0: 'Kierkegaard' })).toEqual(['Kierkegaard', 'Ødegård', 'Blixen'])
		expect(outputs(danes, { 0: 'SK' })).toEqual(['SK', 'ÆÅØ', 'KB'])
	})

	test('case changes on Danish letters', () => {
		expect(outputs(column('søren kierkegaard', 'ærø åsbjørn'), { 0: 'Søren Kierkegaard' })).toEqual(['Søren Kierkegaard', 'Ærø Åsbjørn'])
		expect(outputs(column('søren kierkegaard', 'ærø åsbjørn'), { 0: 'SØREN' })).toEqual(['SØREN', 'ÆRØ'])
	})

	test('a letter written with a combining mark stays whole in an initial', () => {
		expect(outputs(column('Ada Lovelace', 'Åse Bo'), { 0: 'AL' })).toEqual(['AL', 'ÅB'])
	})
})

describe('the preview while typing', () => {
	test('shows the rest while the typed text agrees with the pattern', () => {
		const result = suggestFlashFill(messy, new Map([[0, 'Priyanka']]), { row: 1, text: 'Am' })
		expect(result?.outputs).toEqual(['Priyanka', 'Amitabh', 'Shah'])
	})

	test('typed text that disagrees is learnt as an example, once it fits a pattern', () => {
		expect(suggestFlashFill(messy, new Map([[0, 'Opera']]), { row: 2, text: 'Ru' })).toBeNull()
		expect(suggestFlashFill(messy, new Map([[0, 'Opera']]), { row: 2, text: 'Rukh' })?.outputs).toEqual(['Opera', 'Watchman', 'Rukh'])
	})

	test('a Category column of fixed words previews nothing (Food → Foos, Foot …)', () => {
		const items = column('Bread', 'Glass', 'Toast', 'Pizza', 'Fish')
		const categories = new Map([[0, 'Food']])
		expect(flashFill(items, categories)).toBeNull()
		expect(suggestFlashFill(items, categories, { row: 4, text: 'F' })).toBeNull()
		expect(suggestFlashFill(items, categories, { row: 4, text: 'Food' })).toBeNull()
	})

	test('nothing to show without a finished example or typed text', () => {
		expect(suggestFlashFill(messy, new Map(), { row: 0, text: 'Pri' })).toBeNull()
		expect(suggestFlashFill(messy, new Map([[0, 'Priyanka']]), { row: 1, text: '' })).toBeNull()
		expect(suggestFlashFill(messy, new Map([[1, 'Amitabh']]), { row: 1, text: 'Am' })).toBeNull()
	})
})

describe('speed', () => {
	test('1,000 rows of 3 columns with 2 examples learn and fill in well under 50 ms', () => {
		const firstNames = ['Priyanka', 'Amitabh', 'Shah', 'Søren', 'Karen', 'Ada', 'Alan', 'Grace']
		const lastNames = ['Opera', 'Watchman', 'Don', 'Kierkegaard', 'Blixen', 'Lovelace', 'Turing', 'Hopper']
		const rows = Array.from({ length: 1_000 }, (_, row) => ({
			first: firstNames[row % firstNames.length],
			last: lastNames[(row * 3) % lastNames.length],
			day: (row % 28) + 1,
			month: (row % 12) + 1,
			year: 1950 + (row % 60),
			id: 10_000 + row
		}))
		const sources = rows.map((row) => [`${row.first} ${row.last} ${row.day}/${row.month}/${row.year}`, `ID-${row.id}`, `${row.first.toLowerCase()}@example.com`])
		const pad = (value: number) => String(value).padStart(2, '0')
		const wanted = rows.map((row) => `${row.last}, ${row.first} (${row.id}, ${row.year}-${pad(row.month)}-${pad(row.day)})`)
		const examples = new Map([
			[0, wanted[0]],
			[1, wanted[1]]
		])

		// The best of five: the first is slower than the rest, and a busy machine holds some of them up.
		let best = Infinity
		for (let round = 0; round < 5; round++) {
			const started = performance.now()
			const result = flashFill(sources, examples)
			best = Math.min(best, performance.now() - started)
			expect(result?.outputs).toEqual(wanted)
		}
		expect(best).toBeLessThan(50)
	})

	test('a long cell copied whole still learns within the budget', () => {
		const sentence = 'Wireless noise-cancelling headphones with 30-hour battery life, quick charge (5 min = 3 h), multipoint Bluetooth 5.3 and a foldable design for travel.'
		expect(outputs([[sentence], [sentence.slice(20)], ['x y']], { 0: sentence, 1: sentence.slice(20) })).toEqual([sentence, sentence.slice(20), 'x y'])
	})

	test('a pathological example gives up promptly instead of stalling the sheet', () => {
		const digits = Array.from({ length: 150 }, (_, index) => index % 10).join(' ')
		const sources = [[digits], [digits]]
		const example = new Map([[0, digits.replaceAll(' ', ',').slice(0, 150)]])

		let started = performance.now()
		flashFill(sources, example)
		expect(performance.now() - started).toBeLessThan(300)

		started = performance.now()
		suggestFlashFill(sources, example, { row: 1, text: '0' })
		expect(performance.now() - started).toBeLessThan(100)
	})
})
