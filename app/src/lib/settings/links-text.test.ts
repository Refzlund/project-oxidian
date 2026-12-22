import { expect, test } from 'bun:test'
import { copiedText, LINK_ACTIONS, linkLifetime } from './links-text'
import { qrSvg } from '../components/qr'

test('the three actions, in order, with the owner’s words', () => {
	expect(LINK_ACTIONS.map((a) => [a.kind, a.title])).toEqual([
		['device', 'Set up a computer'],
		['person', 'Invite someone'],
		['widget', 'Pair another phone']
	])
	expect(LINK_ACTIONS[0].explain).toBe('Open this on your computer to get the Oxidian installer.')
})

test('a person’s link lasts 7 days, the others a day (protocol LIMITS)', () => {
	expect(linkLifetime('person')).toBe('7 days')
	expect(linkLifetime('device')).toBe('a day')
	expect(linkLifetime('widget')).toBe('a day')
	expect(LINK_ACTIONS[1].detail).toContain('7 days')
	expect(copiedText('person')).toBe('Link copied. It works once, for 7 days.')
})

test('a QR code is an SVG of the link', () => {
	const svg = qrSvg('oxidian://pair?s=https%3A%2F%2Fs.example&v=home&c=AbCd1234&n=Family')
	expect(svg.startsWith('<svg')).toBe(true)
	expect(svg).toContain('<path')
})
