import { describe, expect, test } from 'bun:test'
import { plainFieldTyping, typingRulesOf } from './plain-field-typing'

const on = { escapeDollar: true, separateArguments: true }

describe('typing in a plain field (a drawing text without Obsidian’s editor)', () => {
	test('a ; between a function’s arguments is written as ,', () => {
		expect(plainFieldTyping('=SUM(1', ';', on)).toBe(',')
		expect(plainFieldTyping('first line\nROUND(2.345', ';', on)).toBe(',')
		expect(plainFieldTyping('=SUM({1, 2', ';', on)).toBeNull()
		expect(plainFieldTyping('A list', ';', on)).toBeNull()
	})

	test('a $ is written as \\$ where auto-escape writes it, reading the paragraph above', () => {
		expect(plainFieldTyping('**', '$', on)).toBe('\\$')
		expect(plainFieldTyping('$a+', '$', on)).toBe('\\$')
		expect(plainFieldTyping('$a = 1\n\\$b = 2\nSUM(', '$', on)).toBe('\\$')
		expect(plainFieldTyping('$a = 1\n\nSUM(', '$', on)).toBeNull()
		expect(plainFieldTyping('$V^*', '$', on)).toBeNull()
	})

	test('neither inside a fenced code block, nor with its setting off, nor for other characters', () => {
		expect(plainFieldTyping('```\n=SUM(1', ';', on)).toBeNull()
		expect(plainFieldTyping('```\nx\n```\n=SUM(1', ';', on)).toBe(',')
		expect(plainFieldTyping('=SUM(1', ';', { ...on, separateArguments: false })).toBeNull()
		expect(plainFieldTyping('**', '$', { ...on, escapeDollar: false })).toBeNull()
		expect(plainFieldTyping('=SUM(1', ',', on)).toBeNull()
	})

	test('the rules follow the settings: escaping needs Variables and its setting, ; needs Inline maths', () => {
		const settings = { variables: { enabled: true, autoEscape: true }, math: { enabled: true } }
		expect(typingRulesOf(settings)).toEqual(on)
		expect(typingRulesOf({ ...settings, variables: { enabled: false, autoEscape: true } }).escapeDollar).toBe(false)
		expect(typingRulesOf({ ...settings, math: { enabled: false } }).separateArguments).toBe(false)
	})
})
