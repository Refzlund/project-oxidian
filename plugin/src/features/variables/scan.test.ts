import { describe, expect, test } from 'bun:test'
import { lineRange, scan } from './scan'

describe('lineRange', () => {
	const text = 'zero\none\ntwo\nthree'
	const slice = (a: number, b: number) => text.slice(...lineRange(text, a, b))

	test('single and multiple lines', () => {
		expect(slice(0, 0)).toBe('zero\n')
		expect(slice(1, 2)).toBe('one\ntwo\n')
		expect(slice(3, 3)).toBe('three')
		expect(slice(0, 3)).toBe(text)
	})

	test('past the end', () => {
		expect(slice(7, 9)).toBe('')
	})
})

const names = (text: string) => scan(text).assignments.map((a) => `${a.name}=${a.expression}@${a.source}`)
const refs = (text: string) => scan(text).references.map((r) => r.raw)

describe('assignments', () => {
	test('bold, with ** or __, and escaped $', () => {
		expect(names('Budget: **$budget = 300** and __$name = Arthur__ and **\\$x = 1**')).toEqual([
			'budget=300@bold',
			'name=Arthur@bold',
			'x=1@bold'
		])
	})

	test('several on one line, and expressions', () => {
		expect(names('**$a = 1** **$b = $a * (2 + 3)**')).toEqual(['a=1@bold', 'b=$a * (2 + 3)@bold'])
	})

	test('inline code', () => {
		expect(names('Set `$rate = 0.25` here; `code $x` is not one')).toEqual(['rate=0.25@code'])
	})

	test('plain code blocks only', () => {
		const text = [
			'```',
			'$a = 1',
			'not an assignment',
			'```',
			'```md',
			'  $b = 2',
			'```',
			'~~~txt',
			'$c = 3',
			'~~~',
			'```js',
			'$d = 4',
			'```'
		].join('\n')
		expect(names(text)).toEqual(['a=1@block', 'b=2@block', 'c=3@block'])
	})

	test('ignores frontmatter, code, comments and maths', () => {
		const text = [
			'---',
			'note: "**$fm = 1**"',
			'---',
			'```js',
			'**$js = 1**',
			'```',
			'%% **$comment = 1** %%',
			'<!-- **$html = 1** -->',
			'$$',
			'**$math = 1**',
			'$$',
			'**$real = 1**'
		].join('\n')
		expect(names(text)).toEqual(['real=1@bold'])
	})

	test('plain bold and unicode names', () => {
		expect(names('**not $an assignment** **$størrelse = 2**')).toEqual(['størrelse=2@bold'])
	})

	test('positions cover the whole assignment', () => {
		const text = 'ab **$x = 3** cd'
		const [a] = scan(text).assignments
		expect(text.slice(a.start, a.end)).toBe('**$x = 3**')
	})

	test('Windows line endings', () => {
		expect(names('---\r\na: 1\r\n---\r\n```\r\n$a = 1\r\n```\r\n**$b = 2**')).toEqual(['a=1@block', 'b=2@bold'])
	})

	test('a large note scans quickly', () => {
		const text = Array.from({ length: 5000 }, (_, i) => `Line ${i} with \`code\` and **$v${i} = ${i}** and {{$v${i}}}`).join('\n')
		const started = performance.now()
		const result = scan(text)
		expect(result.assignments.length).toBe(5000)
		expect(result.references.length).toBe(5000)
		expect(performance.now() - started).toBeLessThan(250)
	})

	test('an unclosed code block hides the rest of the note', () => {
		expect(names('```\n$a = 1\n**$b = 2**')).toEqual(['a=1@block'])
	})
})

describe('equations and calculations', () => {
	test('bold equations, not assignments', () => {
		const s = scan('**$x + 2 = 3** **$y = 4** **$result = $y + 5 = ** **plain bold**')
		expect(s.equations.map((e) => `${e.left}=${e.right}`)).toEqual(['$x + 2=3'])
		expect(s.assignments.map((a) => `${a.name}=${a.expression}`)).toEqual(['y=4', 'result=$y + 5'])
	})

	test('an assignment never spans lines', () => {
		// From About.md: the closing ** of line 1 must not pair with $x = on line 2 and a later **.
		const text = '**$x + 2 = 3**\n$x = \n\nOr render it directly {{$variable}} which renders as **3**.'
		const s = scan(text)
		expect(s.assignments).toEqual([])
		expect(s.equations.map((e) => `${e.left}=${e.right}`)).toEqual(['$x + 2=3'])
		expect(s.queries.map((q) => q.expression)).toEqual(['$x'])
	})

	test('a closing ** is never read as the start of an assignment or equation', () => {
		expect(scan('**Total:** $y = 5, see **notes**').assignments).toEqual([])
		expect(scan('__a__ $z = 7 __b__').assignments).toEqual([])
		expect(scan('**a** $x + 1 = 2 **b**').equations).toEqual([])
		expect(scan('**Total:** **$y = 5**').assignments.map((a) => a.name)).toEqual(['y'])
	})

	test('an inserted answer does not change what is assigned', () => {
		const before = scan('**$result = $variable + 5 = **').assignments[0]
		const after = scan('**$result = $variable + 5 = 8**').assignments[0]
		expect(before.expression).toBe('$variable + 5')
		expect(after.expression).toBe('$variable + 5')
		expect(scan('**$a = $b = 3**').assignments[0].expression).toBe('$b')
		expect(scan('**$s = "a=b"**').assignments[0].expression).toBe('"a=b"')
	})

	test('text values containing = are kept whole', () => {
		const expressions = (text: string) => scan(text).assignments.map((a) => a.expression)
		expect(expressions('**$link = https://youtube.com/watch?v=abc**')).toEqual(['https://youtube.com/watch?v=abc'])
		expect(expressions('`$q = a=b`')).toEqual(['a=b'])
		expect(expressions('```\n$u = key=value\n```')).toEqual(['key=value'])
		expect(expressions('**$formula = E = mc^2**')).toEqual(['E = mc^2'])
		expect(expressions('**$cmp = a == b**')).toEqual(['a == b'])
		expect(expressions('**$n = 2 == 2**')).toEqual(['2 == 2'])
	})

	test('an empty assignment is a question, not an assignment', () => {
		const s = scan('`$x =`\n```\n$y =\n$z + 1 = 3\n```')
		expect(s.assignments).toEqual([])
		expect(s.equations.map((e) => e.left)).toEqual(['$z + 1'])
		expect(s.queries.map((q) => q.expression)).toEqual(['$y'])
	})

	test('calculations at line ends, with positions', () => {
		const text = 'Intro\n2 + 2 =\n**$r = 1 + 1 = **'
		const s = scan(text)
		expect(s.queries.map((q) => q.expression)).toEqual(['2 + 2', '1 + 1'])
		const [q] = s.queries
		expect(text.slice(q.start, q.end)).toBe('2 + 2 =')
		expect(q.answerAt).toBe(q.end)
		expect(q.needsSpace).toBe(true)
	})

	test('not in code, comments or other code blocks', () => {
		const s = scan('`2 + 2 =`\n%% 1 + 1 = %%\n```js\n3 + 3 =\n```\n4 + 4 =')
		expect(s.queries.map((q) => q.expression)).toEqual(['4 + 4'])
	})
})

describe('references', () => {
	test('all four kinds', () => {
		const { references } = scan('{{$x}} {{Picture}} {{Projects/Oxidian/About$variable}} {{People/Arthur:Picture}}')
		expect(references.map((r) => r.target)).toEqual([
			{ kind: 'variable', name: 'x' },
			{ kind: 'property', name: 'Picture' },
			{ kind: 'variable', note: 'Projects/Oxidian/About', name: 'variable' },
			{ kind: 'property', note: 'People/Arthur', name: 'Picture' }
		])
	})

	test('not inside code or comments', () => {
		expect(refs('`{{$x}}` %% {{$y}} %% {{$z}}\n```\n{{$w}}\n```')).toEqual(['$z'])
	})

	test('escaped $ and Note:$name', () => {
		const { references } = scan('{{\\$a}} {{People/Arthur:$var}} {{People/Arthur\\$var}}')
		expect(references.map((r) => r.target)).toEqual([
			{ kind: 'variable', name: 'a' },
			{ kind: 'variable', note: 'People/Arthur', name: 'var' },
			{ kind: 'variable', note: 'People/Arthur', name: 'var' }
		])
	})

	test('invalid ones are ignored', () => {
		expect(refs('{{}} {{ }} {{$}} {{$1x}} {{:a}}')).toEqual([])
	})
})

describe('spreadsheet values section', () => {
	test('is skipped like a drawing text section', () => {
		const text = '**$a = 1**\n<!-- oxidian-sheet-values -->\n| | A |\n| 1 | **$b = 2** {{$a}} |\n<!-- /oxidian-sheet-values -->\n{{$a}}'
		const result = scan(text)
		expect(result.assignments.map((a) => a.name)).toEqual(['a'])
		expect(result.references).toHaveLength(1)
	})
})

describe('what the page shows nowhere is no statement (a link’s destination, a wikilink’s target, an embed)', () => {
	// A PDF's file name is the downloader's choice and every link to the PDF names it. Inert names shaped as the
	// scanner reads a bold equation or assignment (nothing here works anything out).
	const name = 'Report__$total + 1 = 3__final.pdf'
	const statements = (text: string) => {
		const found = scan(text)
		return [...found.assignments, ...found.equations].map((s) => `${s.source}:${text.slice(s.start, s.end)}`)
	}

	test('the premise: shown, the same text is a bold equation', () => {
		expect(statements(`see __$total + 1 = 3__ here`)).toEqual(['bold:__$total + 1 = 3__'])
	})

	test("in a wikilink's target, an embed's, or a Markdown link's destination, it is none", () => {
		expect(statements(`> — [[${name}#page=3|p. 3]]`)).toEqual([])
		expect(statements(`![[Report__$a = 1__p2.png]]`)).toEqual([])
		expect(statements(`see [p. 3](${name.replace(/ /g, '%20')}#page=3)`)).toEqual([])
		expect(statements(`see [p. 3](<${name}#page=3>)`)).toEqual([])
		expect(statements(`![chart](Report__$a%20=%201__p2.png)`)).toEqual([])
	})

	test('the controls: one written beside a link, or in the text a link shows, still counts', () => {
		expect(statements(`**$x = 3** and [[${name}#page=3|p. 3]]`)).toEqual(['bold:**$x = 3**'])
		expect(statements('see [**$y + 1 = 3**](https://example.invalid/)')).toEqual(['bold:**$y + 1 = 3**'])
		expect(statements('see [[Note|**$x = 3**]]')).toEqual(['bold:**$x = 3**'])
	})
})
