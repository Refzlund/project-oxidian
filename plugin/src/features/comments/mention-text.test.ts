import { expect, test } from 'bun:test'
import { formatMention } from '@oxidian/comments/mentions'
import { mentionQuery, toStored, toTyped } from './mention-text'

const dev = { name: 'Dev Gupta', id: 'a9-Rt4wZcQ1e' }
const ann = { name: 'Ann', id: 'p-ann' }
const annLee = { name: 'Ann Lee', id: 'p-annlee' }

test('picked names become stored mentions; longer names first; a name inside a word does not', () => {
	expect(toStored('Over to @Dev Gupta, thanks', [dev])).toBe(`Over to ${formatMention('Dev Gupta', dev.id)}, thanks`)
	expect(toStored('@Ann Lee and @Ann', [ann, annLee])).toBe(`${formatMention('Ann Lee', annLee.id)} and ${formatMention('Ann', ann.id)}`)
	expect(toStored('@Annabel', [ann])).toBe('@Annabel')
	expect(toStored('@Ann', [])).toBe('@Ann')
})

test('a stored text reads back as typed, and stores the same again', () => {
	const stored = `Hi ${formatMention('Dev Gupta', dev.id)} and ${formatMention('A [b]', 'p-x')} ${formatMention('Dev Gupta', dev.id)}`
	const typed = toTyped(stored)
	expect(typed).toEqual({ text: 'Hi @Dev Gupta and @A [b] @Dev Gupta', picked: [dev, { name: 'A [b]', id: 'p-x' }] })
	expect(toStored(typed.text, typed.picked)).toBe(stored)
})

test('the @ query before the caret', () => {
	expect(mentionQuery('@')).toBe('')
	expect(mentionQuery('hello @de')).toBe('de')
	expect(mentionQuery('mail me@home')).toBeNull()
	expect(mentionQuery('@dev gupta')).toBeNull()
})
