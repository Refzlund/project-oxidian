import { describe, expect, test } from 'bun:test'
import { toggleTask } from './tasks'

describe('ticking tasks in drawing text', () => {
	test('ticks and unticks the task drawn at that place', () => {
		const text = '- [ ] one\n- [x] two\n- [ ] three'
		expect(toggleTask(text, 0)).toBe('- [x] one\n- [x] two\n- [ ] three')
		expect(toggleTask(text, 1)).toBe('- [ ] one\n- [ ] two\n- [ ] three')
		expect(toggleTask(text, 2)).toBe('- [ ] one\n- [x] two\n- [x] three')
	})

	test('any mark counts as ticked, and the rest of the line stays', () => {
		expect(toggleTask('* [/] half **done**', 0)).toBe('* [ ] half **done**')
		expect(toggleTask('1. [ ] first', 0)).toBe('1. [x] first')
		expect(toggleTask('  - [ ] nested', 0)).toBe('  - [x] nested')
		expect(toggleTask('> - [ ] quoted', 0)).toBe('> - [x] quoted')
	})

	test('only task lines count: other lines and lists in between are skipped', () => {
		const text = 'Title\n- plain item\n- [ ] task\n[ ] not a task'
		expect(toggleTask(text, 0)).toBe('Title\n- plain item\n- [x] task\n[ ] not a task')
		expect(toggleTask(text, 1)).toBeNull()
	})

	test('tasks in fenced code are text, not counted', () => {
		const text = '```\n- [ ] code\n```\n- [ ] real'
		expect(toggleTask(text, 0)).toBe('```\n- [ ] code\n```\n- [x] real')
		// A different fence inside doesn't close it.
		expect(toggleTask('~~~\n```\n- [ ] code\n~~~\n- [ ] real', 0)).toBe('~~~\n```\n- [ ] code\n~~~\n- [x] real')
	})

	test('tasks in comments and maths blocks draw no checkbox, so they are not counted', () => {
		expect(toggleTask('%%\n- [ ] old\n%%\n- [ ] new', 0)).toBe('%%\n- [ ] old\n%%\n- [x] new')
		expect(toggleTask('<!--\n- [ ] old\n-->\n- [ ] new', 0)).toBe('<!--\n- [ ] old\n-->\n- [x] new')
		expect(toggleTask('$$\n- [ ] x\n$$\n- [ ] new', 0)).toBe('$$\n- [ ] x\n$$\n- [x] new')
		// A one-line comment closes on its own line.
		expect(toggleTask('%% note %%\n- [ ] new', 0)).toBe('%% note %%\n- [x] new')
	})

	test('a mark needs a space (or the end of the line) after it to be a task', () => {
		expect(toggleTask('- [x]foo\n- [ ] real', 0)).toBe('- [x]foo\n- [x] real')
		expect(toggleTask('- [ ]', 0)).toBe('- [x]')
	})

	test('no such task: null', () => {
		expect(toggleTask('no tasks here', 0)).toBeNull()
		expect(toggleTask('- [ ] one', 3)).toBeNull()
	})
})
