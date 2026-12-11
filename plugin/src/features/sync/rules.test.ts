import { expect, test } from 'bun:test'
import { checkRule, describeInvitePreview, describeWho, newDraft, previewRule, toDraft, toggleWho, toInput, type RuleDraft } from './rules'

const notes = [
	{ path: 'Work/plan.md', text: '# Plan\n#secret\n' },
	{ path: 'Work/todo.md', text: 'todo\n' },
	{ path: 'Diary/today.md', text: '---\nPrivate: true\n---\nhi\n' },
	{ path: 'Diary/ideas.md', text: '---\nStatus: draft\n---\n' }
]
const rule = (over: Partial<RuleDraft>): RuleDraft => ({ ...newDraft(), ...over })

test('a draft needs a filter that parses and someone to apply to', () => {
	expect(checkRule(rule({ filter: '' }))).toContain('Write a filter')
	expect(checkRule(rule({ filter: 'file.inFolder("Work")', who: [] }))).toContain('Choose who')
	expect(checkRule(rule({ filter: 'file.inFolder(' }))).not.toBeNull()
	expect(checkRule(rule({ filter: 'file.inFolder("Work")' }))).toBeNull()
	expect(checkRule(rule({ filter: '{"and": ["file.inFolder(\\"Work\\")", "file.hasTag(\\"secret\\")"]}' }))).toBeNull()
})

test('the preview lists what the filter matches', () => {
	expect(previewRule(rule({ filter: 'file.inFolder("Work")' }), notes)).toEqual({ count: 2, sample: ['Work/plan.md', 'Work/todo.md'] })
	expect(previewRule(rule({ filter: 'file.hasTag("secret")' }), notes)).toEqual({ count: 1, sample: ['Work/plan.md'] })
	expect(previewRule(rule({ filter: 'Status == "draft"' }), notes)).toEqual({ count: 1, sample: ['Diary/ideas.md'] })
	expect('error' in previewRule(rule({ filter: 'file.inFolder(' }), notes)).toBe(true)
})

test("the server's invite preview in words", () => {
	expect(describeInvitePreview({ files: 1277, edit: 1200, read: 40, hidden: 37 })).toBe(
		"Someone you invite now would see 1,240 of the vault's 1,277 shared files (1,200 to edit, 40 read only); 37 would be hidden from them."
	)
	expect(describeInvitePreview({ files: 2, edit: 1, read: 0, hidden: 1 })).toBe(
		"Someone you invite now would see 1 of the vault's 2 shared files (1 to edit); 1 would be hidden from them."
	)
})

test('rules round-trip between the server and the editor', () => {
	const group = { or: ['file.inFolder("A")', 'file.inFolder("B")'] }
	const d = toDraft({ id: 'r1', filter: group, who: ['p1'], level: 'read' })
	expect(d.filter).toBe(JSON.stringify(group))
	expect(toInput(d)).toEqual({ id: 'r1', filter: group, who: ['p1'], level: 'read' })
	expect(toInput(toDraft({ id: '', filter: ' file.hasTag("x") ', who: 'everyone', level: 'hidden' })).filter).toBe('file.hasTag("x")')
})

test('choosing who', () => {
	const people = [
		{ personId: 'a', name: 'Arthur' },
		{ personId: 'b', name: 'Basia' }
	] as never
	expect(toggleWho('everyone', 'b')).toEqual(['b'])
	expect(toggleWho(['b'], 'a')).toEqual(['b', 'a'])
	expect(toggleWho(['b', 'a'], 'b')).toEqual(['a'])
	expect(toggleWho(['a'], 'everyone')).toBe('everyone')
	expect(toggleWho('everyone', 'everyone')).toEqual([])
	expect(describeWho(['b', 'gone'], people)).toBe('Basia, someone removed')
	expect(describeWho('everyone', people)).toBe('Everyone')
})
