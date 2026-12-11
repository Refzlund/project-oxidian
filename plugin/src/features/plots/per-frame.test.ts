import { describe, expect, test } from 'bun:test'
import { perFrame } from './per-frame'

describe('perFrame', () => {
	test("passes each key's latest value on once per frame", () => {
		const frames: (() => void)[] = []
		const seen: [string, number][] = []
		const slide = perFrame((name: string, value: number) => seen.push([name, value]), (flush) => frames.push(flush))
		slide('a', 1)
		slide('a', 2)
		slide('b', 5)
		slide('a', 3)
		expect(seen).toEqual([])
		expect(frames).toHaveLength(1)
		frames[0]()
		expect(seen).toEqual([
			['a', 3],
			['b', 5]
		])
		slide('a', 4)
		expect(frames).toHaveLength(2)
		frames[1]()
		expect(seen.at(-1)).toEqual(['a', 4])
	})
})
