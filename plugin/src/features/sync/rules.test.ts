import { expect, test } from 'bun:test'
import { checkRule, describeInvitePreview, describeWho, newDraft, previewRule, ruleTrouble, toDraft, toggleWho, toInput, type RuleDraft } from './rules'
import { ruleName } from './sharing/wording'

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

test("a filter that is more than is read can't be saved, and the line under it says why", () => {
	const long = Array.from({ length: 20_000 }, (_, i) => `file.inFolder("Archive/Folder ${i}")`)
	const why = "This filter can't be read: it's longer than 500,000 characters. Split it into several, or name folders instead of single files."
	expect(checkRule(rule({ filter: long.join(' || ') }))).toBe(why)
	expect(checkRule(rule({ filter: JSON.stringify({ or: long }) }))).toBe(why)
	expect(checkRule(rule({ filter: long.slice(0, 10_000).join(' || ') }))).toBeNull()
})

test('a rule the server can no longer read keeps its text, and says what comes of it until it is saved again', () => {
	const people = [{ personId: 'b', name: 'Basia' }] as never
	const why = "This filter can't be read: it has groups inside groups more than 500 deep."
	const text = `${'{"or":['.repeat(600)}"true"${']}'.repeat(600)}`
	const stored = toDraft({ id: 'r1', filter: text, who: ['b'], level: 'read', unread: why })
	expect(stored).toMatchObject({ id: 'r1', filter: text, who: ['b'], level: 'read' })
	expect(JSON.stringify(toInput(stored))).toBe(`{"id":"r1","filter":${text},"who":["b"],"level":"read"}`)
	const until = 'Until you change or delete this rule and save, it counts as hiding all your files from'
	expect(ruleTrouble(stored, checkRule(stored), people)).toBe(`${why} ${until} Basia: no new ones reach them, and those they already have go when they move or their properties change. You still have them all.`)
	// The server's word counts where this Oxidian could read it.
	const other = toDraft({ id: 'r2', filter: 'true', who: 'everyone', level: 'read', unread: 'Why not.' })
	expect(ruleTrouble(other, checkRule(other), people)).toBe(`Why not. ${until} everyone else: no new ones reach them, and those they already have go when they move or their properties change. You still have them all.`)
	expect(ruleTrouble({ ...other, filter: 'false' }, null, people)).toBeNull()
	expect(ruleTrouble(rule({}), 'Write a filter', people)).toBe('Write a filter')
	expect(ruleName({ id: 'r1', filter: text, who: ['b'], level: 'read', unread: why }, 2)).toBe(`2: ${text.slice(0, 200)}… (it can't be read, so it hides every file: see Sharing rules in Oxidian's settings)`)
	expect(ruleName({ id: 'r', filter: 'true', who: ['b'], level: 'read' }, 1)).toBe('1: true')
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
