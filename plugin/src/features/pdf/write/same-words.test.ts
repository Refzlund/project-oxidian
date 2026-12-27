import { describe, expect, test } from 'bun:test'
import { comparedWith, holds, repeats } from './same-words'

/** Whether words are found to repeat a phrase. */
const same = (words: string | string[], phrase: string) => repeats([words].flat(), [comparedWith(phrase)].filter((each) => each !== null))

describe('the same words', () => {
	test('whatever their case, spaces, lines and formatting', () => {
		for (const words of ['jane doe', 'Signed by\nJANE  DOE.', '**Ja**ne Doe', 'Jane<br>Doe', '<b>Jane</b>&nbsp;Doe', 'Ｊａｎｅ Doe']) expect([words, same(words, 'Jane Doe')]).toEqual([words, true])
		for (const words of ['Jane', 'jane do']) expect([words, same(words, 'Jane Doe')]).toEqual([words, true])
		for (const words of ['Jan de Vries', 'Doe', '', 'ne']) expect([words, same(words, 'Jane Smith')]).toEqual([words, false])
		expect(same(['Jane', ' Doe'], 'Jane Doe, director')).toBe(true)
		expect(same(['See Jane', 'Doe there'], 'Jane Doe')).toBe(true)
		expect(same('Ask Bob', 'Bob')).toBe(true)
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
			['90906', '９０９０６'],
			['13579', '\u{116db}\u{116dd}\u{116df}\u{116e1}\u{116e3}'],
			['Kjoebenhavn', 'Kjœbenhavn'],
			['Soren', 'Søren'],
			['Lukasz', 'Łukasz'],
			['Thordis', 'Þórdis'],
			['Dorde', 'Đorđe']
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

	test('a number with other digits joined to it', () => {
		for (const [words, phrase] of [
			['Paid from 3218 1234567890 in May', 'IBAN: DK5032181234567890'],
			['Call 12 34 56 78 on Monday', 'Tel. +4512345678'],
			['Try +44 7700 900123 after six', 'Mobile 07700900123 (evenings)'],
			['Try +447700900123 after six', 'Mobile 07700900123 (evenings)'],
			['Try 00447700900123 after six', 'Mobile 07700900123 (evenings)'],
			['Customer 4711 has paid', 'Customer number 004711, due in May'],
			['Ruf 01701234567 an', 'Mobil: +491701234567 privat'],
			['It goes to account 0532013000 there', 'IBAN DE89370400440532013000'],
			['It is 123456', 'No. 991234567'],
			['The car AB12345', 'AB 12 345 2019 120.000 km']
		]) expect([words, same(words, phrase)]).toEqual([words, true])
		expect(same('It is 12345', 'No. 991234567')).toBe(false)
	})

	test('an amount without its cents', () => {
		for (const [words, phrase] of [['He gets 45.000 kr. a month', 'Gross pay 45.000,00 kr.'], ['He gets $5,400', 'Pay: $5,400.00'], ['5400 it is', 'Pay 5400,00'], ['5.400 it is', 'Pay 5 400,00 now'], ['45.000,00 it is', 'Pay 45.000 kr.']]) expect([words, same(words, phrase)]).toEqual([words, true])
		expect(same('It was in 2026', 'Since 2026.12.31')).toBe(false)
	})

	test('a name and an address within other words', () => {
		const phrase = 'The contract with Jane Doe-Müller is void'
		for (const words of ['Ask Jane Doe-Müller about it', 'ask jane doe-muller', 'Doe-Müller, Jane signed']) expect([words, same(words, phrase)]).toEqual([words, true])
		for (const words of ['Ask Jane about it', 'It is a contract with John', 'Anyone is void of it']) expect([words, same(words, phrase)]).toEqual([words, false])
		for (const contact of ['Contact: jane@example.com today', 'E-mail:jane@example.com (work)', 'Contact/jane@example.com/Bob', 'e-mail.jane@example.com']) expect([contact, same('Mail jane@example.com about it', contact)]).toEqual([contact, true])
	})

	test('a name as it stands, with what belongs to it', () => {
		for (const name of ['Jan van der Berg', 'Maria de la Cruz', 'J. Kestrel', 'J.R.R. Kestrel', 'Anna B. Kestrel', 'Anna B Kestrel', 'J Kestrel', 'Mr J Kestrel', 'Kestrel, J.', 'Anna K.', 'Anna della Rovere', 'Marta dell’Acqua', "Marta degl'Innocenti", 'Ana dagli Orti', 'E Kestrel', 'Kestrel, A.', 'Carla degli Esposti', 'Mr. Doe', 'Ahmed al-Hassan', 'José d’Avila', 'Jane Doe Jr.', 'Jane DOE', 'JANE DOE', 'Bo Øst', "Conor O'Brien"]) {
			for (const phrase of [`Signed by ${name} for the company`, `It is ${name}’s house`]) {
				expect([name, phrase, same(`Ask ${name} about it`, phrase)]).toEqual([name, phrase, true])
				expect([name, phrase, same(`ask ${name.toLowerCase()} about it`, phrase)]).toEqual([name, phrase, true])
			}
		}
		for (const [words, phrase] of [
			['Ask Anna Kestrel about it', 'Signed by Anna B. Kestrel today'],
			['Ask Anna B. Kestrel about it', 'Signed by Anna Kestrel today'],
			['Kestrel, Anna has it', 'Signed by Anna B. Kestrel today'],
			['ask jane müller about it', 'Signed by Jane M¨uller today'],
			['Ask Conor O’Brien about it', 'Signed by Conor OʼBrien today'],
			['Ask Jane Doe about it', 'SIGNED BY JANE DOE TODAY'],
			['Ask Jane Doe about it', 'signed byJane Doetoday'],
			['Ask **Jane** **Doe** about it', 'Signed by J a n e D o e today']
		]) expect([words, same(words, phrase)]).toEqual([words, true])
	})

	test('other words and numbers aren’t the same', () => {
		for (const [words, phrase] of [
			['Paid from 1234-0000-9012', '1234-5678-9012'],
			['Room 12', 'Room no. 12 of the house'],
			['Take 123456', 'Rooms 123 and 456'],
			['It was in 2026', '31.12.2026'],
			['Page 34 of 56', '+45 12 34 56 78'],
			['Costs 400', '5.400,00 in all'],
			['A nice day', 'Account 1234-5678-9012'],
			['The house of Jane', 'Jane has the car of John'],
			['It is a data contract', 'Under A Contract today'],
			['ask jane doe', 'Jane against Doe today'],
			['THE SHIP IS LATE', 'THE SHIP WAS SOLD'],
			['There is a plan for that', 'Do it according to Plan A. It is due'],
			['Particularly important', 'As set out in Part I. of it'],
			['Ask Jane or call the office: Doe', 'Signed by Jane Doe today']
		]) expect([words, same(words, phrase)]).toEqual([words, false])
	})

	test('a long phrase is quick', () => {
		const phrase = Array.from({ length: 20_000 }, (_, i) => i * 7919).join(' ')
		const from = performance.now()
		expect(comparedWith(phrase)!.parts.length).toBeLessThan(80_000)
		for (const long of ['Ab', '1', 'Ab-', 'A’', '-', 'a.', '’s', 'A. ']) comparedWith(long.repeat(100_000 / long.length))
		expect(performance.now() - from).toBeLessThan(5_000)
	})
})

test('a name with three short words within it', () => {
	expect(repeats(['Ana de la O. Ruiz'], [comparedWith('signed by Ana de la O. Ruiz today')!])).toBe(true)
	expect(repeats(['Ask Ana Ruiz'], [comparedWith('signed by Ana de la O. Ruiz today')!])).toBe(true)
})

test('a short name in quotation marks', () => {
	for (const phrase of ["signed by 'Al Bo' today", 'signed by ‘Al Bo’ today']) expect(repeats(['Al Bo is here'], [comparedWith(phrase)!])).toBe(true)
})

test('words that hold a phrase, not those that are only part of it', () => {
	const phrases = [comparedWith('The lease with Jane Doe, 1234-5678')!]
	for (const words of ['Jane Doe', 'lease_doe-jane', 'note 12345678', 'about the lease with jane doe 1234 5678 (copy)']) expect([words, holds([words], phrases)]).toEqual([words, true])
	for (const words of ['The lease', 'lease', '']) expect([words, holds([words], phrases)]).toEqual([words, false])
	expect(repeats(['The lease'], phrases)).toBe(true)
	expect(holds(['Jane Doe'], [])).toBe(false)
})
