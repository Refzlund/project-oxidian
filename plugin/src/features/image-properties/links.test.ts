import { describe, expect, test } from 'bun:test'
import { findLinks } from './links'

const targets = (text: string) => findLinks(text).map((link) => link.linktext)

describe('findLinks', () => {
	test('wikilinks with alias and heading', () => {
		expect(targets('Hi [[Malte Arthur Refslund|Arthur]] and [[Claude#Intro]].')).toEqual([
			'Malte Arthur Refslund',
			'Claude#Intro'
		])
	})

	test('positions point at the first bracket', () => {
		const [link] = findLinks('ab [[Claude]] cd')
		expect(link).toEqual({ start: 3, end: 13, linktext: 'Claude' })
	})

	test('markdown links, encoded and angle-bracketed', () => {
		expect(targets('[Arthur](People/Malte%20Arthur%20Refslund.md) [B](<People/Barbara Mikołaszek.md>)')).toEqual([
			'People/Malte Arthur Refslund.md',
			'People/Barbara Mikołaszek.md'
		])
	})

	test('skips embeds, escaped links, images and web links', () => {
		expect(targets('![[Claude]] \\[[Claude]] ![pic](a.png) [site](https://example.com) [mail](mailto:a@b.c)')).toEqual([])
	})

	test('mixed, sorted by position', () => {
		expect(targets('[x](B.md) then [[A]]')).toEqual(['B.md', 'A'])
	})

	test('empty targets are ignored', () => {
		expect(targets('[[ ]] [x]()')).toEqual([])
	})
})
