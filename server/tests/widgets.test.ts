import { expect, test } from 'bun:test';
import { addTask, noteText, tasks, toggleTask, widgetNotePath, type Edit } from '../src/core/widgets';

const apply = (text: string, e: Edit) => text.slice(0, e.at) + e.insert + text.slice(e.at + e.remove);

const LIST = '# Shopping\n- [ ] milk\n- [x] eggs\n  * [ ] nested bread\n```\n- [ ] not a task\n```\n1. [ ] numbered\n';

test('finds to-dos in order, nested and numbered too, but not in code blocks', () => {
	expect(tasks(LIST).map((t) => [t.text, t.done])).toEqual([
		['milk', false],
		['eggs', true],
		['nested bread', false],
		['numbered', false]
	]);
});

test('ticks the n-th to-do; refuses a stale one; a no-op when already so', () => {
	const e = toggleTask(LIST, 0, true, 'milk') as Edit;
	expect(apply(LIST, e)).toContain('- [x] milk');
	expect(apply(LIST, toggleTask(LIST, 1, false) as Edit)).toContain('- [ ] eggs');
	expect(toggleTask(LIST, 0, true, 'oat milk')).toBe('conflict');
	expect(toggleTask(LIST, 9, true)).toBe('not-found');
	expect(toggleTask(LIST, 1, true)).toBeNull();
});

test('adds a to-do after the last one, or at the end', () => {
	expect(apply(LIST, addTask(LIST, 'butter'))).toContain('1. [ ] numbered\n- [ ] butter\n');
	expect(apply('notes', addTask('notes', 'a'))).toBe('notes\n- [ ] a\n');
	expect(apply('', addTask('', 'a\nb'))).toBe('- [ ] a b\n');
});

test('a new note: frontmatter, safe names', () => {
	expect(noteText({ 'Start Date': '2026-12-11', title: 'Dentist', allDay: true }, 'bring card\n')).toBe(
		'---\nStart Date: 2026-12-11\ntitle: Dentist\nallDay: true\n---\nbring card\n'
	);
	expect(noteText({ title: 'a: b # c' })).toBe('---\ntitle: "a: b # c"\n---\n');
	expect(widgetNotePath('Calendar', 'Dentist')).toBe('Calendar/Dentist.md');
	expect(widgetNotePath('Calendar/2026', 'a/b')).toBe('Calendar/2026/a b.md');
	expect(widgetNotePath('../x', 'a')).toBeNull();
	expect(widgetNotePath('.obsidian/plugins', 'a')).toBeNull();
	expect(widgetNotePath('Calendar', '')).toBeNull();
	// Control characters, Windows' reserved names, trailing dots and spaces.
	expect(widgetNotePath('Calendar', 'x\n---\nPrivate: false')).toBe('Calendar/x --- Private false.md');
	expect(widgetNotePath('Calendar', 'CON')).toBeNull();
	expect(widgetNotePath('nul', 'a')).toBeNull();
	expect(widgetNotePath('Calendar', 'Meeting. ')).toBe('Calendar/Meeting.md');
});
