import { describe, expect, test } from 'bun:test'
import { noteForNavigator } from './content'

describe('noteForNavigator', () => {
	const text = '---\na: {{x}}\n---\n{{Picture|107}} Hi {{$y}} and {{bad}} {{Other|}}'
	const at = (raw: string) => {
		const start = text.indexOf(raw, 15)
		return { start, end: start + raw.length }
	}

	test('replaces values, drops images, keeps unusable references, ignores the frontmatter', () => {
		const result = noteForNavigator(text, 16, [
			{ start: text.indexOf('{{x}}'), end: text.indexOf('{{x}}') + 5, shows: { text: 'X' } },
			{ ...at('{{Picture|107}}'), shows: { image: 'pic.png' } },
			{ ...at('{{$y}}'), shows: { text: '5' } },
			{ ...at('{{bad}}'), shows: null },
			{ ...at('{{Other|}}'), shows: { image: 'other.png' } }
		])
		expect(result.content).toBe('---\na: {{x}}\n---\n Hi 5 and {{bad}} ')
		expect(result.image).toBe('pic.png')
	})

	test('no references: unchanged, no image', () => {
		expect(noteForNavigator('plain', 0, [])).toEqual({ content: 'plain', image: null })
	})
})
