import { describe, expect, test } from 'bun:test'
import { comparedWith, repeats } from './same-words'

/** Whether words are found to repeat a phrase. */
const same = (words: string | string[], phrase: string) => repeats([words].flat(), [comparedWith(phrase)].filter((each) => each !== null))

describe('the same words', () => {
	test('whatever their case, spaces, lines and formatting', () => {
		for (const words of ['jane doe', 'Signed by\nJANE  DOE.', '**Ja**ne Doe', 'Jane<br>Doe', '<b>Jane</b>&nbsp;Doe', 'Ｊａｎｅ Doe']) expect([words, same(words, 'Jane Doe')]).toEqual([words, true])
		for (const words of ['Jane', 'jane do']) expect([words, same(words, 'Jane Doe')]).toEqual([words, true])
		for (const words of ['Jan de Vries', 'Doe', '', 'ne']) expect([words, same(words, 'Jane Smith')]).toEqual([words, false])
		expect(same(['Jane', ' Doe'], 'Jane Doe, director')).toBe(true)
		expect(same(['See Jane', 'Doe there'], 'Jane Doe')).toBe(true)
	})

	test('words between angle brackets are words too', () => {
		expect(same('Write to <jane@example.com> today', 'jane@example.com')).toBe(true)
	})

	test('accents, letters written as others, and digits of other scripts', () => {
		for (const [words, phrase] of [
			['Müller', 'M¨uller'],
			['Müller', 'Mu¨ller'],
			['Mu\u0308ller', 'Müller'],
			['Jose', 'José'],
			['Strasse', 'Straße'],
			['Straße', 'STRASSE'],
			['Kjaer', 'Kjær'],
			['ISIK', 'Işık'],
			['12345678', '١٢٣٤٥٦٧٨'],
			['12345678', '۱۲۳۴۵۶۷۸'],
			['12345678', '१२३४५६७८'],
			['90906', '９０９０６']
		]) expect([words, same(`It is ${words} here`, `${phrase}`)]).toEqual([words, true])
		// (One syllable of Hangul is one letter.)
		expect(comparedWith('김')).toBeNull()
	})

	test('a number, whatever stands beside it', () => {
		const words = 'Paid from 1234-5678-9012 in May'
		for (const phrase of ['31.12.2026 1234-5678-9012 5.400,00', 'Account no.:1234-5678-9012', 'IBAN123456789012', 'No. 123456789012kr', 'line 7\n1234 5678 9012\n8', 'DK50 1234 5678 9012']) expect([phrase, same(words, phrase)]).toEqual([phrase, true])
		expect(same('Call 12 34 56 78 today', '+45 12 34 56 78')).toBe(true)
		expect(same('5841-<b>6179</b>-7731 it is', 'No. 5841 6179 7731')).toBe(true)
		expect(same('146126<br>728347 it is', 'No. 146126728347')).toBe(true)
		expect(same('It ends with 5678-9012', 'Account 1234-5678-9012')).toBe(true)
		expect(same('My code is X7K-9P2', 'Code:X7K-9P2 (new)')).toBe(true)
		expect(same('4711 it is', 'Gate:4711')).toBe(true)
		expect(same('4711 it is', 'Gates 4711 12 34')).toBe(true)
	})

	test('a name and an address within other words', () => {
		const phrase = 'The contract with Jane Doe-Müller is void'
		for (const words of ['Ask Jane Doe-Müller about it', 'ask jane doe-muller', 'Doe-Müller, Jane signed']) expect([words, same(words, phrase)]).toEqual([words, true])
		for (const words of ['Ask Jane about it', 'It is a contract with John', 'Anyone is void of it']) expect([words, same(words, phrase)]).toEqual([words, false])
		expect(same('Mail jane@example.com about it', 'Contact: jane@example.com today')).toBe(true)
	})

	test('other words and numbers aren’t the same', () => {
		for (const [words, phrase] of [
			['Paid from 1234-0000-9012', '1234-5678-9012'],
			['Room 12', 'Room no. 12 of the house'],
			['Take 123456', 'Rooms 123 and 456'],
			['It was in 2026', '31.12.2026'],
			['Page 34 of 56', '+45 12 34 56 78'],
			['Costs 400', '5.400,00 in all'],
			['A nice day', 'Account 1234-5678-9012']
		]) expect([words, same(words, phrase)]).toEqual([words, false])
	})

	test('a long phrase is quick', () => {
		const phrase = Array.from({ length: 20_000 }, (_, i) => i * 7919).join(' ')
		const from = performance.now()
		expect(comparedWith(phrase)!.parts.length).toBeLessThan(80_000)
		expect(performance.now() - from).toBeLessThan(2_000)
	})
})
