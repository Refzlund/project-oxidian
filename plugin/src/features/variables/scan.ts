import { drawingLanguage, findDrawingBlocks, orderedTexts, parseDrawing, textSectionPattern } from '../drawings/format'
import { findSheetBlocks, sheetLanguage, valuesSectionPattern } from '../sheets/format'
import { readBlocks, type Span } from './blocks'
import { braceTarget, findBraces, hasOptionBar, isInlineCalculation, type BraceTarget } from './brace'
import { hasEmphasis, stringEnd } from './emphasis'
import { inlineSpans, lineCodeSpans } from './inline'
import { pageLayout, type PageLayout } from './page'
import { assignmentLine, boldSpan, parseEquation } from './equation'
import { parseStrict } from './expression'
import { findFormulas, findQuery, lastAnswerSplit, linePrefixSource, refusedValue, type FormulaMatch } from './query'
import { isFormulaValue } from './spreadsheet-functions'
import { answerPlaceAfterMaths, equalsInMaths, operandText, type Operand } from './latex/calculate'
import { variableNameSource } from './reference'

/**
 * How an assignment is written: `**$x = 3**` (bold), `` `$x = 3` `` (inline code), a line of a plain
 * code block (block), `$x = 3` filling a line of text (plain), or `{{$x = 3}}`, shown as its value (brace).
 */
export type AssignmentSource = 'bold' | 'code' | 'block' | 'plain' | 'brace'

export interface Assignment {
	name: string
	/** The expression text after `=` (without a trailing `=` asking for the answer). */
	expression: string
	/** Range of the whole assignment, e.g. `**$x = 3**`; for a plain one, from its `$` to the line's end. */
	start: number
	end: number
	source: AssignmentSource
	/**
	 * The calculation that is the whole value and asks for its answer, where it holds LaTeX (`**$r = $\frac12$ =**`,
	 * `**$r = $\frac12=$**`): the assignment takes that answer, as `**$r = 1/2 =**` takes 0.5 (`linkAskingFormulas`).
	 */
	asking?: Query
}

/** An equation like `**$x + 2 = 3**`; it defines the one variable not assigned above it. */
export interface Equation {
	left: string
	right: string
	start: number
	end: number
	source: AssignmentSource
	/**
	 * A bold equation right after the one before it: only spaces and at most one line break between them (the
	 * next line of the same paragraph, or the same line). Such a run can be one system (`evaluate.ts`).
	 */
	followsEquation?: boolean
}

/** A `{{...}}`: a reference (`{{$x}}`), or a calculation shown as its value (`{{=SUM(1, 2)}}`, `{{$x = 3}}`). */
export interface Reference {
	/** The text between `{{` and `}}`. */
	raw: string
	target: BraceTarget
	start: number
	end: number
	/**
	 * Reading view shows nothing of it where it sits (a link's destination, an image, inline maths or code,
	 * …; see page.ts), so no `{{…}}` on the page is its pair. It still counts as Live Preview shows it.
	 */
	hidden?: true
	/** Reading view shows it among the page's footnotes, in the one numbered this (1 first), not where it sits. */
	footnote?: number
}

/**
 * A calculation ending in `=` whose answer is shown after it, e.g. `$variable + 5 =`, or a `=` formula
 * (`=SUM(123+24)`): the same maths, where a top-level `=` compares (rule 7).
 */
export interface Query {
	/** The maths, or for a formula its text with the leading `=`. */
	expression: string
	/** Start of the expression. */
	start: number
	/** Just after the `=`; for a formula without a closing `=`, just after the formula. */
	end: number
	/** Where the answer goes: after the `=` and the spaces following it. */
	answerAt: number
	/** No space after the `=`, so inserting the answer adds one. */
	needsSpace: boolean
	/** A `=` formula: the same maths as a calculation, but a top-level `=` compares (rule 7). */
	formula?: boolean
	/** A formula without a closing `=`: its answer is shown and written as ` = 147`. */
	withEquals?: boolean
	/** A formula whose answer is already written after it (`=SUM(1, 2) = 3`): evaluated, but nothing is shown. */
	written?: boolean
	/**
	 * Why it is no maths, in words that say what to write instead (`10 % 3 =`: write MOD(10, 3)): its answer is
	 * this error (`query.ts` `QueryMatch.refused`).
	 */
	refused?: string
	/**
	 * A maths region asking for its answer (`$\frac12$ =`): `expression` is its LaTeX, without the `$` or `$$`
	 * around it (`display` for `$$…$$`), and `start` is its opening `$` ([[Calculate LaTeX formulas]]).
	 */
	latex?: 'inline' | 'display'
	/**
	 * A maths region asking with an `=` of its own, its last character (`$\frac12=$`): that `=` and the spaces
	 * before it. `end` is just after the closing `$`; writing the answer moves the `=` out (`answerChange`).
	 */
	equalsInMaths?: { from: number; to: number }
	/** A calculation with `$…$` formulas inside it (`$\frac12$ + 1 =`), each the value it works out to (`calculateQuery`). */
	maths?: MathsRegion[]
	/**
	 * In a line of a plain code block: Reading view shows the code as written, so the answer goes into the
	 * rendered code, at this line of the block, and an answer written into the note there needs no `\`
	 * before a `$`.
	 */
	inCode?: CodeLine
}

/** A maths region: `$…$`, or `$$…$$` (`display`), from its opening `$` to just after its closing one. */
export interface MathsRegion {
	from: number
	to: number
	/** Its LaTeX, without the `$` around it, nor the quote markers before its later lines. */
	latex: string
	display: boolean
}

/** A line of a plain code block. */
export interface CodeLine {
	/** Where the block's first line (after its opening fence) starts in the note: the same for all its lines. */
	block: number
	/** The line's number in the block, 0 for the first: the rendered code shows its lines in the same order. */
	line: number
}

export interface Scan {
	assignments: Assignment[]
	equations: Equation[]
	references: Reference[]
	queries: Query[]
	/**
	 * `{{…}}` Reading view shows as text and that work nothing out: calculations written after `\{{`, and
	 * every `{{…}}` in a raw HTML block. Reading view pairs the page's `{{…}}` with these too, so they stay text.
	 */
	escaped?: Reference[]
	/**
	 * The maths regions outside code and comments (`$…$` read as Obsidian reads it, and `$$…$$`), in order;
	 * absent when there are none. What asks for an answer ([[Calculate LaTeX formulas]]).
	 */
	maths?: MathsRegion[]
	/**
	 * The maths regions Reading view draws, where they differ from `maths`: in a paragraph where it pairs a plain
	 * assignment line's `$` with a `$` on another line (`Rent was $500⏎$rent = 650`), it draws one formula across
	 * them, while `maths` reads the line as Live Preview does (see `inlineMathsAndCode`). Absent when they are
	 * `maths`. Reading view pairs the maths it draws with these, by place and count (`drawnMathsRegions`).
	 */
	drawnMaths?: MathsRegion[]
	/** `oxidian-drawing` blocks and their texts (see `drawingScans`). */
	drawings?: DrawingScan[]
	/**
	 * `oxidian-sheet` blocks, in order. Their named cells (`$total =SUM(…)`) are worked out by the
	 * spreadsheet feature when the note is evaluated (`NoteContext.sheetBlock`), as assignments at the
	 * block's place: text below a block sees them, text above doesn't.
	 */
	sheets?: SheetBlockScan[]
}

/** Where an `oxidian-sheet` block sits in a note, and its text. */
export interface SheetBlockScan {
	/** Start of the opening fence: values assigned above it are what its formulas see. */
	start: number
	/** End of the closing fence: its named cells count from here. */
	end: number
	/** The block's text (the spreadsheet's lines). */
	source: string
}

/**
 * The texts of one drawing block, each scanned on its own. Their items get positions inside the block,
 * one apart, in reading order, so the note's evaluation sees them in that order. The texts' assignments
 * and equations also go into the note's scan; references and calculations stay here, because only the
 * drawing shows them.
 */
export interface DrawingScan {
	/** The block's start and end in the note. */
	from: number
	to: number
	texts: { id: string; scan: Scan }[]
}

// (An assignment line, a bold span and an equation are read by `equation.ts`'s rules.)
// Spacing is `[ \t]`, never `\s`: an assignment must stay on one line (a `\s` here once matched from one
// line's closing `**` across `$x =` on the next line to a later `**`). And like Markdown, an opening
// marker is directly followed by the text (`**$x`), so a closing `**` followed by a space
// (`**Total:** $y = 5, see **notes**`) can't start one.
// Its head, up to the spaces after `=`: the marker, and the name. The rest is `boldAssignments`'.
const boldAssignmentHead = new RegExp(`(\\*\\*|__)\\\\?\\$(${variableNameSource})[ \\t]*=[ \\t]*`, 'gu')
// A plain assignment starts its line (after list, quote, task and heading markers, as calculations do)
// and runs to the line's end, so a `$` mid-sentence (`Price: $x = 3`) stays prose. Groups: the markers,
// the assignment, its name, its expression (with the spaces after `=`, as `assignmentLine`'s). `$a => b`
// points; it doesn't assign. (`$a == $b` doesn't either: its expression starts with `=`, which
// `assignedExpression` reads as empty.)
const plainAssignment = new RegExp(
	`^(${linePrefixSource})(\\\\?\\$(${variableNameSource})[ \\t]*=(?!>)(.*?))[ \\t]*$`,
	'u'
)
// A drawing note's text section only repeats the drawing's texts for search; the drawing block is what counts.
const sectionPatterns = [textSectionPattern, valuesSectionPattern]
// A `%%` comment starting a line is a block (blocks.ts). One starting later is closed by the next `%%`,
// even on a later line: Obsidian shows such a pair's text, but reading more as a comment only assigns less.
// None of these starts inside a code span (`` `%%` `` is code): the search goes on after the span.
const inlineSkipPatterns = [/%%[\s\S]*?%%/g, /<!--[\s\S]*?-->/g, /\$\$[\s\S]*?\$\$/g]
// A line ending as a calculation asks: `=`, maybe the closing `$` of a formula holding it, then what may follow any asking `=`.
const endsAsking = /=\s*\$?\s*(?:\*\*|__|\*|_)?\s*\|?\s*$/

/**
 * An assignment's expression. When it is maths followed by another `=` (outside quotes and `{{…}}`), only the
 * maths counts: in `**$r = $a + 5 = **` or, once the answer is inserted, `**$r = $a + 5 = 8**`, that is
 * `$a + 5`, and what follows the second `=` is just the answer. Anything else is kept whole, so text
 * like `https://youtube.com/watch?v=abc` or `E = mc^2` stays intact. Empty means no assignment.
 *
 * A value that is a formula with its own `=` (`**$tax = =10%**`) keeps that `=`, and follows the formula
 * rules (see `formulaValue`).
 *
 * An `=` inside brackets never ends the maths, an equation's `==` included: `**$r = SOLVE($x^2 == 4, $x) =**`
 * asks for the answer of `SOLVE($x^2 == 4, $x)` (Math Q9). The maths before such an `=` never parsed (its
 * brackets were open), so skipping it changes no older assignment.
 */
export function assignedExpression(expression: string): string {
	const formula = formulaValue(expression)
	if (formula !== null) return formula
	let quote: string | null = null
	let braces = 0
	// Open `(` and `{` (an array literal's), outside `{{…}}`.
	let depth = 0
	for (let i = 0; i < expression.length; i++) {
		const c = expression[i]
		if (quote) {
			if (c === '\\') i++
			else if (c === quote) quote = null
		} else if (c === '"' || c === "'") {
			quote = c
		} else if (c === '{' && expression[i + 1] === '{') {
			braces++
			i++
		} else if (c === '}' && expression[i + 1] === '}' && braces > 0) {
			braces--
			i++
		} else if (braces > 0) {
			continue
		} else if (c === '(' || c === '{') {
			depth++
		} else if (c === ')' || c === '}') {
			depth--
		} else if (c === '=' && depth === 0) {
			// The `=` of `<=` and `>=` compares: `**$ok = $a >= 3 = **` asks for TRUE or FALSE.
			if (expression[i - 1] === '<' || expression[i - 1] === '>') continue
			const before = expression.slice(0, i).trim()
			const isAnswer = expression[i + 1] !== '=' && expression[i - 1] !== '='
			// A remainder refused (`$a %3 + 1 =`, rule 3) asks too: the value is that refusal, as without the ` =`.
			if (isAnswer && (before === '' || parseStrict(before) !== null || refusedValue(before) !== null)) return before
			return expression.trim()
		}
	}
	return expression.trim()
}

/**
 * An assignment's value written as a formula with its own `=`: `=10%`, `=SUM(1, 2) =` asking for its answer,
 * or `=SUM(1, 2) = 3` with the answer written after its last ` = `. Returns the formula with its `=` and
 * without what follows it, or null when the value isn't a formula. As in note text, a space comes before the
 * formula's `=` and the formula follows straight after it: `$a ==3` and `$a == $b` compare, they don't assign.
 * @param expression - the assignment's text after its `=`, with the spaces there
 */
export function formulaValue(expression: string): string | null {
	if (!/^\s+=[^\s=]/.test(expression)) return null
	const text = expression.trim()
	if (/\s=$/.test(text)) {
		const asking = text.slice(0, -1).trimEnd()
		return isValue(asking) ? asking : null
	}
	const split = lastAnswerSplit(text)
	if (split !== -1 && text.slice(split + 1).trim() !== '') {
		const formula = text.slice(0, split).trimEnd()
		if (isValue(formula)) return formula
	}
	return isValue(text) ? text : null
}

// (Its callers import it from here, as before the rules moved to `equation.ts`.)
export { parseEquation }

/**
 * Whether a value written with its own `=` is one: a formula, or one the grammar refuses with a reason (`=10 % 3`),
 * which the assignment then holds as that error rather than holding nothing (`evaluate.ts` `assignedValue`).
 */
const isValue = (formula: string) => isFormulaValue(formula) || refusedValue(formula) !== null


/**
 * The maths regions Reading view draws in a scanned note, in order (`Scan.drawnMaths`, else `Scan.maths`): what
 * its drawn `.math` elements are paired with. An answer whose region isn't one of these (the maths after a plain
 * assignment line Reading view draws into one formula with it) has no drawn maths to go beside.
 */
export function drawnMathsRegions(noteScan: Scan): MathsRegion[] {
	return noteScan.drawnMaths ?? noteScan.maths ?? []
}

/** Finds assignments, equations, `{{...}}` references and `... =` calculations in a Markdown note, in order. */
export function scan(text: string): Scan {
	const assignments: Assignment[] = []
	const equations: Equation[] = []
	const queries: Query[] = []

	// One byte per character: 1 where the text is code, a comment, maths or frontmatter.
	const skipped = new Uint8Array(text.length + 1)
	const skip = ({ from, to }: Span) => skipped.fill(1, from, to)

	const blocks = readBlocks(text)
	blocks.code.forEach(skip)

	for (const pattern of sectionPatterns) {
		for (const m of text.matchAll(pattern)) {
			if (!skipped[m.index]) skip({ from: m.index, to: m.index + m[0].length })
		}
	}
	const codeSpans = lineCodeSpans(text).filter(({ from }) => !skipped[from])
	// Where the code span covering each position ends (0 for none): a comment or maths can't start inside one.
	const codeEnd = new Int32Array(text.length + 1)
	for (const { from, to } of codeSpans) codeEnd.fill(to, from, to)
	// `$$…$$` maths, inline or a block, which can ask for its answer like `$…$` maths (`latexQueries`).
	const displayMaths: MathsRegion[] = []
	for (const pattern of inlineSkipPatterns) {
		pattern.lastIndex = 0
		for (let m = pattern.exec(text); m; m = pattern.exec(text)) {
			if (codeEnd[m.index]) pattern.lastIndex = codeEnd[m.index]
			else if (!skipped[m.index]) {
				skip({ from: m.index, to: m.index + m[0].length })
				// `\$$` is an escaped `$` and then one more, which Obsidian draws as no maths.
				if (m[0].startsWith('$$') && text[m.index - 1] !== '\\') displayMaths.push(displayRegion(text, m.index, m.index + m[0].length))
			}
		}
	}
	// After the patterns: a drawing's text section and a spreadsheet's values section start with a `<!--`
	// comment, which must not be skipped yet when their patterns look for them.
	blocks.commentsAndMaths.forEach(skip)

	// Inline maths and code spans read across each paragraph's (and table cell's) lines, as Reading view reads
	// them: `reading` for where the page draws things. What a line is reads them as `inline`, where a plain
	// assignment line's `$` pairs only within its line, as Live Preview reads it (see `inlineMathsAndCode`).
	const paragraphs = [...blocks.paragraphs, ...tableCells(text, blocks.tableRows)]
	const { reading, live: inline } = inlineMathsAndCode(text, paragraphs)

	for (const { from, to, content } of codeSpans) {
		if (skipped[from]) continue
		skip({ from, to })
		// Backticks inside inline maths (`$y + `$x = 3`$`) are maths there, not code.
		if (inline.isMaths(from)) continue
		const assignment = assignmentLine.exec(content)
		const expression = assignment ? assignedExpression(assignment[2]) : ''
		if (assignment && expression) {
			assignments.push({ name: assignment[1], expression, start: from, end: to, source: 'code' })
		}
	}

	const isSkipped = anyIn(skipped)

	for (const { from, to, name, assigned } of boldAssignments(text)) {
		const expression = assignedExpression(assigned)
		// Emphasis inside it (`**$c = ~~1~~**`) shows formatted text, which assigns nothing (as a cell reads it too).
		if (!expression || hasEmphasis(assigned) || isSkipped(from, to)) continue
		assignments.push({ name, expression, start: from, end: to, source: 'bold' })
	}

	let lastBoldEquation = -1
	for (const m of text.matchAll(boldSpan)) {
		const from = m.index
		const to = from + m[0].length
		if (isSkipped(from, to)) continue
		const equation = parseEquation(m[2])
		if (!equation) continue
		const follows = lastBoldEquation >= 0 && /^[ \t]*(?:\r?\n)?[ \t]*$/.test(text.slice(lastBoldEquation, from))
		equations.push({ ...equation, start: from, end: to, source: 'bold', ...(follows && { followsEquation: true }) })
		lastBoldEquation = to
	}

	// Obsidian shows a raw HTML block's text as is: `**` there isn't bold, and nothing in it assigns.
	const inHtml = anyIn(spanMask(text.length, blocks.html))
	const inTable = anyIn(spanMask(text.length, blocks.tableRows))
	// A statement whose `=` the page shows nowhere (in a link's destination, a wikilink's target or an embed, a
	// link's title, an HTML tag; see page.ts) is none, as no `{{…}}` calculation there is below: a file name in
	// every link to it (`[[Report__$total + 1 = 3__.pdf]]`, a PDF's name being the downloader's choice) assigns
	// nothing. By its `=`, not its whole span: a value holding a tag (`$x = <expression>`) still assigns. Worked
	// out only when there is a statement to judge. A statement is judged on the page as `inline` reads it, as
	// it is judged everywhere else: a link that Reading view draws inside a formula across lines
	// (`Rent $500 [t](**\$x = 3**)⏎$rent = 650`) is a link there, and its destination assigns nothing.
	let drawnLayout: PageLayout | null = null
	let liveLayout: PageLayout | null = null
	const drawnLayoutOf = () => (drawnLayout ??= pageLayout(text, paragraphs, reading.at))
	const layoutOf = () => (inline === reading ? drawnLayoutOf() : (liveLayout ??= pageLayout(text, paragraphs, inline.at)))
	const equalsShownNowhere = ({ start, end }: { start: number; end: number }) => {
		const equals = text.indexOf('=', start)
		return equals !== -1 && equals < end && layoutOf().hidden[equals] === 1
	}
	// Inline maths or code is not Markdown: a bold assignment or equation inside it (`see $y + **\$x = 3**$`)
	// shows as maths. In a table cell, one maths merely touches does too (`| **$x = 3** and $y$ |`).
	const notBold = (statement: { start: number; end: number; source: AssignmentSource }) => {
		const { start, end, source } = statement
		return (
			inHtml(start, end) ||
			(source === 'bold' &&
				(inline.isInside(start, end) || (inTable(start, end) && inline.touches(start, end)) || equalsShownNowhere(statement)))
		)
	}
	removeWhere(assignments, notBold)
	removeWhere(equations, notBold)

	// A line holding code, a comment or a bold assignment or equation is prose around them, not a plain
	// assignment; a raw HTML line or a table row is neither, nor one whose `=` the page shows nowhere.
	const inBold = anyIn(spanMask(text.length, [...assignments, ...equations].map((s) => ({ from: s.start, to: s.end }))))
	const isTaken = (from: number, to: number) =>
		isSkipped(from, to) || inBold(from, to) || inHtml(from, to) || inTable(from, to)
	assignments.push(...plainAssignments(text, isTaken, inline).filter((assignment) => !equalsShownNowhere(assignment)))

	// A `{{…}}` calculation touching inline maths or code read across a paragraph's lines, as Reading view
	// reads them (`reading`, and its page layout: the page's `{{…}}` are paired with these in order), is shown
	// as that, so it assigns nothing:
	// `{{$a = 3}} and {{$b = 4}}` unescaped is maths from the first `$` to the second. And so does one the
	// page shows nowhere (a link's title, an HTML attribute, an image's alt text, a footnote nothing refers
	// to; see page.ts): what the page doesn't show assigns nothing, as in a raw HTML block. A reference there
	// keeps showing where Live Preview shows it (it doesn't read maths across lines); Reading view hides it.
	const braces = findBraces(text)
	const bracesLayout = braces.length ? drawnLayoutOf() : null
	const references: Reference[] = []
	const escaped: Reference[] = []
	for (const { raw, from, to } of braces) {
		if (isSkipped(from, to)) continue
		const target = braceTarget(raw)
		if (!target) continue
		const hidden = !!bracesLayout?.hidden[from] || reading.touches(from, to)
		if (isInlineCalculation(target) && hidden) continue
		const brace: Reference = { raw, target, start: from, end: to }
		if (hidden) brace.hidden = true
		const footnote = bracesLayout?.footnoteAt?.[from]
		if (footnote) brace.footnote = footnote
		// `\{{` is text (as auto-escape reads it), and so is any `{{…}}` in a raw HTML block (as Obsidian
		// shows it): it works nothing out. Reading view shows it as `{{…}}`.
		if (inHtml(from, to) || (isInlineCalculation(target) && text[from - 1] === '\\')) {
			escaped.push(brace)
			continue
		}
		references.push(brace)
		// `{{$x = 3}}` assigns at its place. After the plain assignments: a line it sits in can still be one.
		// One with a `|` shows an error and assigns nothing (see `calculationOptionsError`).
		if (target.kind === 'assignment' && !hasOptionBar(target.expression)) {
			assignments.push({ name: target.name, expression: target.expression, start: from, end: to, source: 'brace' })
		}
	}
	const calculations = references.filter((r) => isInlineCalculation(r.target))

	// An assignment's or equation's `=` (`**$v =AVERAGE($a, $b)**`) never starts a formula, nor does one
	// inside a `{{…}}` calculation (`{{$x =SUM(1, 2)}}`, which shows its own value). A formula holding a
	// `{{$x = 2}}` is still one.
	const statements = [...assignments.filter((a) => a.source !== 'brace'), ...equations]
	const inStatement = anyIn(spanMask(text.length, statements.map((s) => ({ from: s.start, to: s.end }))))
	const insideCalculation = anyIn(spanMask(text.length, calculations.map((c) => ({ from: c.start + 1, to: c.end }))))
	const isStatement = (from: number, to: number) => inStatement(from, to) || insideCalculation(from, from + 1)
	// But an assignment's value written as a formula (`**$tax = =10% =**`) is one: asking for its answer
	// shows it, as after any formula. Its answer isn't shown without the asking `=`, as for any assignment.
	const formulaValues = new Set(assignments.filter((a) => a.source !== 'brace').map(formulaValueStart(text)))
	const isShownFormula = (formula: Query) => !formula.withEquals && formulaValues.has(formula.start)

	// Maths regions, and those followed by `=`. No plain calculation ever takes the same `=`: what comes
	// before it ends with the maths' closing `$`, which note maths never reads (`latex/calculate.test.ts`).
	const mathsOf = (cover: InlineCover) => [...cover.maths.filter(({ from, to }) => !isSkipped(from, to)), ...displayMaths].sort((a, b) => a.from - b.from)
	const maths = mathsOf(inline)
	queries.push(...latexQueries(text, maths))

	// Calculations ending a line with `=`, and `=` formulas, outside code. A calculation may hold inline formulas.
	const inlineFormulas = maths.filter((region) => !region.display)
	const formulaCalculationEnds = new Set<number>()
	let nextFormula = 0
	let offset = 0
	for (const line of text.split('\n')) {
		const lineStart = offset
		offset += line.length + 1
		if (!line.includes('=')) continue
		const content = line.replace(/\r$/, '')
		const formulas = findFormulas(content)
			.map((match) => toFormulaQuery(match, lineStart))
			.filter((f) => !isSkipped(f.start, f.end) && (!isStatement(f.start, f.end) || isShownFormula(f)))
		queries.push(...formulas)
		const plain = findQuery(content)
		// The formulas from this line on (lines come in order): reading them all for every line would be quadratic.
		while (nextFormula < inlineFormulas.length && inlineFormulas[nextFormula].from < lineStart) nextFormula++
		const lineFormulas: MathsRegion[] = []
		for (let i = nextFormula; i < inlineFormulas.length && inlineFormulas[i].to <= lineStart + content.length; i++) lineFormulas.push(inlineFormulas[i])
		// (Only a line ending in an asking `=`, inside its last formula or not, can hold one: the cheap test first.)
		const asks = lineFormulas.length > 0 && endsAsking.test(content)
		const withFormulas = asks ? formulaCalculation(content, lineStart, lineFormulas) : null
		// The longer calculation: `$\frac12$ + $a =` is the half plus $a, not $a alone.
		const query = withFormulas && (!plain || lineStart + plain.expressionStart > withFormulas.start) ? withFormulas : plain && toQuery(plain, lineStart)
		if (!query || isSkipped(query.start, query.end)) continue
		queries.push(query)
		if (query.maths) formulaCalculationEnds.add(query.end)
	}
	// A formula asking by itself (`$x$ =`) that is the end of a longer calculation (`3 + $x$ =`) is part of it.
	removeWhere(queries, (query) => !!query.latex && formulaCalculationEnds.has(query.end))

	// Plain code blocks: one assignment, equation or calculation per line. Each block's lines come one note
	// line after another (blank ones too), so a gap starts the next block.
	let codeLine: CodeLine = { block: -1, line: 0 }
	let previousNoteLine = -1
	for (const { start: lineStart, content } of blocks.plainLines) {
		const noteLine = text.lastIndexOf('\n', lineStart - 1) + 1
		const follows = previousNoteLine !== -1 && text.indexOf('\n', previousNoteLine) + 1 === noteLine
		codeLine = follows ? { block: codeLine.block, line: codeLine.line + 1 } : { block: lineStart, line: 0 }
		previousNoteLine = noteLine
		const indent = content.search(/\S/)
		const start = lineStart + Math.max(0, indent)
		const end = lineStart + content.trimEnd().length
		const assignment = assignmentLine.exec(content)
		const expression = assignment ? assignedExpression(assignment[2]) : ''
		let isStatementLine = false
		// Where a value written as a formula starts (`$tax = =10% =`): its formula still asks for its answer.
		let formulaValueAt = -1
		if (assignment && expression) {
			const statement: Assignment = { name: assignment[1], expression, start, end, source: 'block' }
			assignments.push(statement)
			isStatementLine = true
			formulaValueAt = formulaValueStart(text)(statement)
		} else {
			const equation = parseEquation(content)
			if (equation) equations.push({ ...equation, start, end, source: 'block' })
			isStatementLine = !!equation
		}
		const formulas = findFormulas(content)
			.map((match) => toFormulaQuery(match, lineStart))
			.filter((f) => !isStatementLine || (f.start === formulaValueAt && !f.withEquals))
		// Reading view shows these answers inside the rendered code (see `Query.inCode`).
		queries.push(...formulas.map((f): Query => ({ ...f, inCode: codeLine })))
		const query = findQuery(content)
		if (query) queries.push({ ...toQuery(query, lineStart), inCode: codeLine })
	}

	const drawings = text.includes(drawingLanguage) ? drawingScans(text) : []
	for (const drawing of drawings) {
		for (const { scan: s } of drawing.texts) {
			assignments.push(...s.assignments)
			equations.push(...s.equations)
		}
	}

	linkAskingFormulas(text, assignments, queries)

	const byStart = (a: { start: number }, b: { start: number }) => a.start - b.start
	assignments.sort(byStart)
	equations.sort(byStart)
	queries.sort(byStart)
	const result: Scan = { assignments, equations, references, queries }
	if (escaped.length) result.escaped = escaped
	if (maths.length) result.maths = maths
	if (inline !== reading) result.drawnMaths = mathsOf(reading)
	if (drawings.length) result.drawings = drawings
	if (text.includes(sheetLanguage)) {
		const sheets = findSheetBlocks(text).map((block) => ({ start: block.from, end: block.to, source: block.source }))
		if (sheets.length) result.sheets = sheets
	}
	return result
}

/**
 * Gives each assignment whose whole value is a calculation holding LaTeX that asks for its answer (`**$r =
 * $\frac12$ =**`), or did and has it written after it (`**$r = $\frac12$ = 0.5**`), that calculation
 * (`Assignment.asking`), so the variable takes the answer the line shows, as `**$r = 1/2 =**` and
 * `**$r = 1/2 = 0.5**` give 0.5. Its text is no note maths (the `$` of the maths ends it), so without this the
 * variable held the text while the line answered 0.5.
 * @param queries - the note's calculations, any order
 */
function linkAskingFormulas(text: string, assignments: Assignment[], queries: readonly Query[]): void {
	const withLatex = new Map(queries.filter((query) => query.latex || query.maths).map((query) => [query.start, query]))
	for (const assignment of assignments) {
		const { expression } = assignment
		if (assignment.source === 'brace' || !expression.includes('$')) continue
		const valueStart = text.indexOf(expression, assignment.start)
		if (valueStart === -1 || valueStart + expression.length > assignment.end) continue
		const query = withLatex.get(valueStart)
		const asks = query && text.slice(query.start, query.end).trim() === expression
		const asking = asks ? query : answeredFormula(expression, valueStart)
		if (asking) assignment.asking = asking
	}
}

/**
 * Whether an assignment's value (its text after `=`, as `Assignment.expression` holds it) is a calculation holding
 * LaTeX that asks for its answer, or has it written after it, so the variable takes that answer
 * (`linkAskingFormulas`): `$\frac12$ =`, `$\frac12=$`, `$\frac12$ = 0.5`, but not `$\frac12$` or `$a × 2`.
 */
export function asksForFormulaAnswer(value: string): boolean {
	const asks = scan(value).queries.some((query) => query.start === 0 && query.end === value.length && (query.latex || query.maths))
	return asks || answeredFormula(value, 0) !== undefined
}

/**
 * The calculation holding LaTeX that a value asked for before its answer was written after it (`$\frac12$ = 0.5`
 * asked `$\frac12$ =`), placed where the value starts; undefined for any other value. What follows its ` = ` must
 * read as maths, as a written answer does: `$\alpha$ = angle` is a description, and stays text.
 * @param at - where the value starts in the note
 */
function answeredFormula(value: string, at: number): Query | undefined {
	const split = lastAnswerSplit(value)
	if (split === -1 || parseStrict(value.slice(split + 1).trim()) === null) return undefined
	const asked = `${value.slice(0, split).trimEnd()} =`
	const query = scan(asked).queries.find((found) => found.start === 0 && (found.latex || found.maths))
	if (!query || query.end !== asked.length) return undefined
	const moved = ({ from, to }: { from: number; to: number }) => ({ from: from + at, to: to + at })
	return {
		...query,
		start: query.start + at,
		end: query.end + at,
		answerAt: query.answerAt + at,
		...(query.maths && { maths: query.maths.map((region) => ({ ...region, ...moved(region) })) }),
		...(query.equalsInMaths && { equalsInMaths: moved(query.equalsInMaths) })
	}
}

/**
 * Bold assignments (`**$x = 3**`, `__\$x = 3__`), each from its marker to the same marker closing it on its
 * line, with something between. A closed string literal is one token, so `**$x = "**"&A1&"**"**` closes at its
 * last `**`, as a spreadsheet cell reads it (see `hasEmphasis`); an unclosed quote is a plain character.
 * @returns each one's range, name, and its text after `=` (with the spaces after `=`, without those before
 *   the closing marker)
 */
function boldAssignments(text: string): { from: number; to: number; name: string; assigned: string }[] {
	const found: { from: number; to: number; name: string; assigned: string }[] = []
	boldAssignmentHead.lastIndex = 0
	for (let m = boldAssignmentHead.exec(text); m; m = boldAssignmentHead.exec(text)) {
		const marker = m[1]
		const start = m.index + m[0].length
		let close = -1
		for (let i = start; i < text.length && text[i] !== '\n'; ) {
			if (text.startsWith(marker, i)) {
				// Nothing between (`**$x = **`) is no assignment.
				if (i > start) close = i
				break
			}
			const string = text[i] === '"' ? stringEnd(text, i) : -1
			i = string === -1 ? i + 1 : string
		}
		if (close === -1) {
			boldAssignmentHead.lastIndex = m.index + 1
			continue
		}
		// From just after the `=`, with the spaces there (see `assignmentLine`).
		const equalsEnd = m.index + m[0].trimEnd().length
		found.push({ from: m.index, to: close + marker.length, name: m[2], assigned: text.slice(equalsEnd, close).trimEnd() })
		boldAssignmentHead.lastIndex = close + marker.length
	}
	return found
}

/**
 * Plain assignments (`$x = 3`, `- [ ] \$total = $a + $b`): each fills a line of text, after its list,
 * quote, task or heading markers.
 * @param isTaken - whether the range [from, to) of `text` touches code, a comment, maths, frontmatter, raw
 *   HTML, a table row or a bold assignment or equation, which makes the line something other than a plain assignment
 * @param inline - inline maths and code spans, read across each paragraph's lines but with this line's own `$`
 *   read within its line (`inlineMathsAndCode`'s `live`): a line whose `$` starts, ends or sits inside maths
 *   shows as maths, not as an assignment
 */
function plainAssignments(text: string, isTaken: (from: number, to: number) => boolean, inline: InlineCover): Assignment[] {
	const found: Assignment[] = []
	let offset = 0
	for (const line of text.split('\n')) {
		const lineStart = offset
		offset += line.length + 1
		if (!line.includes('$')) continue

		const assignment = readPlainAssignment(line)
		if (!assignment) continue
		const { markers, statement, name, expression } = assignment
		const start = lineStart + markers.length
		const end = start + statement.length
		if (isTaken(start, end) || inline.at[start]) continue
		found.push({ name, expression, start, end, source: 'plain' })
	}
	return found
}

/**
 * A line written as a plain assignment (`$a = 2`, `- \$total = $a + $b`), by its text alone, or null. Whether
 * it assigns depends on its place in the note too (`plainAssignments`).
 * @param line - one line of a note, or of a paragraph read without its container's markers
 * @returns its markers (list, quote, task, heading), the assignment after them, its name and its expression
 */
function readPlainAssignment(line: string): { markers: string; statement: string; name: string; expression: string } | null {
	const m = plainAssignment.exec(line.replace(/\r$/, ''))
	if (!m) return null
	const [, markers, statement, name, assigned] = m
	const expression = assignedExpression(assigned)
	// `$c = **1+2+3** =` shows `1+2+3` in bold: formatted text, which assigns nothing (as a cell reads it too).
	return expression && !hasEmphasis(assigned) ? { markers, statement, name, expression } : null
}

/**
 * Each table row's cells, as one-line paragraphs: Obsidian reads inline maths and code within a cell,
 * never across its `|` borders (an escaped `\|` is no border).
 */
function tableCells(text: string, rows: Span[]): Span[][] {
	const cells: Span[][] = []
	for (const row of rows) {
		let from = row.from
		for (let i = row.from; i < row.to; i++) {
			if (text[i] === '\\') i++
			else if (text[i] === '|') {
				if (i > from) cells.push([{ from, to: i }])
				from = i + 1
			}
		}
		if (row.to > from) cells.push([{ from, to: row.to }])
	}
	return cells
}

/** Removes the items matching `test` from `items`, in place. */
function removeWhere<T>(items: T[], test: (item: T) => boolean) {
	const kept = items.filter((item) => !test(item))
	items.splice(0, items.length, ...kept)
}

/** Inline maths and code spans read across each paragraph's lines (see `inlineSpans`), by position in the note. */
interface InlineCover {
	/** Each position's span: 0 for none, else the span's number (1 first). */
	readonly at: Int32Array
	/** Whether inline maths (not code) covers the position. */
	isMaths(position: number): boolean
	/** Whether a span covers any of [from, to). */
	touches(from: number, to: number): boolean
	/** Whether one span covers all of [from, to). */
	isInside(from: number, to: number): boolean
	/** The inline maths spans, in order. */
	readonly maths: MathsRegion[]
}

/**
 * Inline maths and code spans in the note, each paragraph read across its lines (see `InlineCover`), in two
 * readings that differ only where a plain assignment line's `$` pairs with a `$` on another line of its
 * paragraph (`$a = 2⏎$a^2+2=$`): Reading view draws that as one formula, while Live Preview, where notes are
 * written, reads maths within a line and shows an assignment and then maths. Arthur's rule (2026-12-16): any
 * `$a = 2` line declares, so what a line IS follows Live Preview there.
 * @returns `reading`, for where Reading view draws things (whether a `{{…}}` shows, and the formulas it draws,
 *   `Scan.drawnMaths`, that answers go beside), and `live`, for what each line is (an assignment, a statement in
 *   a link's destination, maths that asks, code). The same cover when no paragraph pairs such a `$` across a
 *   line break.
 */
function inlineMathsAndCode(text: string, paragraphs: Span[][]): { reading: InlineCover; live: InlineCover } {
	const reading = new CoverBuilder(text.length)
	let live: CoverBuilder | null = null
	for (const segments of paragraphs) {
		const joined = segments.map((s) => text.slice(s.from, s.to)).join('\n')
		const spans = inlineSpans(joined)
		const liveSpans = segments.length > 1 ? withAssignmentLinesApart(joined, spans) : spans
		// Until the first paragraph read differently, both readings are the same; only then is a second kept.
		if (liveSpans !== spans) live ??= reading.copy()
		reading.add(segments, joined, spans)
		live?.add(segments, joined, liveSpans)
	}
	const readingCover = reading.cover()
	return { reading: readingCover, live: live?.cover() ?? readingCover }
}

/**
 * A paragraph's spans with the `$` starting each plain assignment line read within its line (`inlineSpans`'
 * `withinLine`), as Live Preview reads it. `spans` itself when none of its maths crosses a line break, the
 * only place the two readings can differ.
 * @param joined - the paragraph's lines, without their container's markers, joined with `\n`
 * @param spans - its spans as Reading view reads them
 */
function withAssignmentLinesApart(joined: string, spans: Span[]): Span[] {
	// (Spans don't overlap, so looking inside each one keeps this linear in the paragraph.)
	const crossesLine = spans.some(({ from, to }) => joined[from] === '$' && joined.slice(from, to).includes('\n'))
	if (!crossesLine) return spans

	// By each line's text alone, on purpose: a line written as an assignment that doesn't assign in the end (one
	// holding code, `plainAssignments`) still pairs no `$` across lines, as Live Preview never does.
	const assignmentDollars = new Set<number>()
	let lineStart = 0
	for (const line of joined.split('\n')) {
		const assignment = readPlainAssignment(line)
		// (An escaped one's place is its `\`, which `inlineSpans` never asks about: `\$` pairs with nothing.)
		if (assignment) assignmentDollars.add(lineStart + assignment.markers.length)
		lineStart += line.length + 1
	}
	return assignmentDollars.size ? inlineSpans(joined, (dollar) => assignmentDollars.has(dollar)) : spans
}

/** Builds an `InlineCover`, paragraph by paragraph (see `inlineMathsAndCode`). */
class CoverBuilder {
	/** Each position's span: 0 for none, else the span's number (1 first). */
	private readonly at: Int32Array
	/** By span number: whether it is maths. */
	private readonly isMaths: boolean[]
	private readonly maths: MathsRegion[]

	/**
	 * @param length - the note's length
	 * @param from - a builder to go on from: what it holds so far is copied, so the two then build apart
	 */
	constructor(length: number, from?: CoverBuilder) {
		this.at = from ? from.at.slice() : new Int32Array(length + 1)
		this.isMaths = from ? [...from.isMaths] : [false]
		this.maths = from ? [...from.maths] : []
	}

	/** A builder holding what this one holds so far, to go on from apart from it. */
	copy(): CoverBuilder {
		return new CoverBuilder(this.at.length - 1, this)
	}

	/**
	 * Covers a paragraph's spans, each position mapped back from the joined lines to the note.
	 * @param segments - the paragraph's lines in the note, without their container's markers
	 * @param joined - those lines joined with `\n`, which `spans` are positions in
	 */
	add(segments: Span[], joined: string, spans: Span[]): void {
		if (!spans.length) return
		// Each joined position back to the note: segment k starts at starts[k] in `joined`.
		const starts: number[] = []
		let offset = 0
		for (const s of segments) {
			starts.push(offset)
			offset += s.to - s.from + 1
		}
		// Spans come in order, so the segment index only ever moves forward.
		let k = 0
		for (const span of spans) {
			const isMaths = joined[span.from] === '$'
			const number = this.isMaths.push(isMaths) - 1
			let first = -1
			let last = -1
			for (let i = span.from; i < span.to; i++) {
				while (k + 1 < starts.length && starts[k + 1] <= i) k++
				const position = segments[k].from + (i - starts[k])
				if (position >= segments[k].to) continue
				this.at[position] = number
				if (first === -1) first = position
				last = position
			}
			// Its LaTeX from the joined lines, so a quote's `>` on a later line isn't part of it.
			if (isMaths) this.maths.push({ from: first, to: last + 1, latex: joined.slice(span.from + 1, span.to - 1), display: false })
		}
	}

	/** The cover built so far. */
	cover(): InlineCover {
		const { at, isMaths } = this
		return {
			at,
			isMaths: (position) => isMaths[at[position]],
			touches: anyIn(at),
			isInside: (from, to) => to > from && at[from] !== 0 && at[from] === at[to - 1],
			maths: this.maths
		}
	}
}

/**
 * A `$$…$$` region from `from` to `to`, its LaTeX without the quote markers (`> `) that continue a quote or
 * callout on its later lines, as Obsidian reads it.
 */
function displayRegion(text: string, from: number, to: number): MathsRegion {
	const lineStart = text.lastIndexOf('\n', from - 1) + 1
	const inQuote = /^[ \t]*>/.test(text.slice(lineStart, from))
	const inner = text.slice(from + 2, to - 2)
	const latex = inQuote ? inner.replace(/\n[ \t]*(?:>[ \t]?)+/g, '\n') : inner
	return { from, to, latex, display: true }
}

/**
 * Maths regions asking for their answer (`$\frac12$ =`, `$$\sqrt{2}$$ =`; see `answerPlaceAfterMaths`), or with
 * an `=` of their own at their end (`$\frac12=$`; `equalsInMaths`), as queries whose expression is the region's
 * LaTeX ([[Calculate LaTeX formulas]]). Maths that holds nothing asks for nothing.
 * @param maths - the note's maths regions outside code and comments
 */
function latexQueries(text: string, maths: MathsRegion[]): Query[] {
	const queries: Query[] = []
	for (const region of maths) {
		const { from, to, latex, display } = region
		// Only spaces come between the maths and its `=`, so what hides the `=` hides the maths too.
		const place = answerPlaceAfterMaths(text, to)
		const inside = place ? null : equalsInMaths(text, region)
		if (inside) {
			const { expression, equals, answerAt, needsSpace } = inside
			queries.push({ expression, start: from, end: to, answerAt, needsSpace, latex: display ? 'display' : 'inline', equalsInMaths: equals })
		}
		if (!place || !latex.trim()) continue
		queries.push({
			expression: latex,
			start: from,
			end: place.equals + 1,
			answerAt: place.answerAt,
			needsSpace: place.needsSpace,
			latex: display ? 'display' : 'inline'
		})
	}
	return queries
}

/**
 * A calculation ending the line with `=` that holds inline formulas, each read as the value it works out to
 * (`EXACTLY($\frac12*\frac13$) =`, `$\frac12$ + 1 =`; `latex/calculate.ts`), or null. A formula alone before the
 * `=` asks by itself (`latexQueries`), so it is none.
 * @param content - the line, without its line break
 * @param lineStart - where the line starts in the note
 * @param formulas - the inline maths regions within the line, in order
 */
function formulaCalculation(content: string, lineStart: number, formulas: MathsRegion[]): Query | null {
	const inLine: (MathsRegion & Operand)[] = formulas.map((region) => ({ ...region, from: region.from - lineStart, to: region.to - lineStart }))
	// The last formula may ask with its own `=` (`1 + $\frac12=$`, as the editor's paired `$` leaves it): the
	// calculation then reads up to it, and its `=` moves out when the answer is written.
	const last = inLine[inLine.length - 1]
	const asking = equalsInMaths(content, last)
	if (asking) inLine[inLine.length - 1] = { ...last, latex: asking.expression, asks: true }
	const { text, operands } = operandText(content, inLine)
	const match = operands.size ? findQuery(text) : null
	if (!match) return null
	const start = match.expressionStart
	const end = asking && match.equals === last.to - 1 ? last.to : start + match.expression.length
	// (A calculation starting or ending inside a formula is no reading of it.)
	if (inLine.some(({ from, to }) => from < end && to > start && (from < start || to > end))) return null
	const inside = inLine.filter(({ from, to }) => from >= start && to <= end)
	if (!inside.length || (inside.length === 1 && inside[0].from === start && inside[0].to === end)) return null
	// (Right after an assignment's `=`, `**$r = $\frac12$ + 1 =**`, the variable takes the answer: `linkAskingFormulas`.)
	const maths = inside.map((region) => ({ ...region, from: region.from + lineStart, to: region.to + lineStart }))
	// A refusal names the maths as written: each formula, not the stand-in variable it was read as (`$\frac12$ * 2`).
	const refused = match.refused === undefined ? undefined : [...operands].reduce((why, [name, latex]) => why.split(`$${name}`).join(`$${latex}$`), match.refused)
	const query = { ...toQuery({ ...match, expression: content.slice(start, end), ...(refused !== undefined && { refused }) }, lineStart), maths }
	if (end !== last.to || !asking) return query
	const at = (offset: number) => lineStart + offset
	return {
		...query,
		end: at(last.to),
		answerAt: at(asking.answerAt),
		needsSpace: asking.needsSpace,
		equalsInMaths: { from: at(asking.equals.from), to: at(asking.equals.to) }
	}
}

/** Answers "is anything in [from, to) marked (non-zero)?" in constant time, from prefix sums of `marked`. */
function anyIn(marked: ArrayLike<number>): (from: number, to: number) => boolean {
	const before = new Uint32Array(marked.length + 1)
	for (let i = 0; i < marked.length; i++) before[i + 1] = before[i] + (marked[i] ? 1 : 0)
	return (from, to) => before[Math.min(to, marked.length)] - before[Math.min(from, marked.length)] > 0
}

/** A mask of a text of `length` characters, 1 inside the spans. */
function spanMask(length: number, spans: Span[]): Uint8Array {
	const mask = new Uint8Array(length + 1)
	for (const { from, to } of spans) mask.fill(1, from, to)
	return mask
}

/** Scans the texts of each `oxidian-drawing` block, placed inside the block in reading order. */
export function drawingScans(text: string): DrawingScan[] {
	return findDrawingBlocks(text).map((block) => {
		let next = block.contentFrom + 1
		const last = Math.max(block.contentFrom + 1, block.to - 1)
		const place = () => Math.min(next++, last)
		const texts = orderedTexts(parseDrawing(block.source)).map((el) => {
			const local = scan(el.text as string)
			type Item = { start: number; end: number }
			const items: Item[] = [...local.assignments, ...local.equations, ...local.references, ...local.queries]
			// Ties: an assignment comes before a calculation at the same place (`**$r = 2 = **`), and a
			// `{{$x = …}}` shows its value before it assigns, so `{{$x = $x + 1}}` reads the `$x` above it.
			const shownFirst = new Set<Item>(local.references.filter((r) => r.target.kind === 'assignment'))
			const rank = (item: Item) => (shownFirst.has(item) ? -1 : local.queries.includes(item as Query) ? 1 : 0)
			items.sort((a, b) => a.start - b.start || rank(a) - rank(b))
			const at = new Map<Item, number>()
			for (const item of items) at.set(item, place())
			const move = <T extends Item>(item: T): T => {
				const p = at.get(item)!
				return { ...item, start: p, end: p }
			}
			const placed: Scan = {
				assignments: local.assignments.map(move),
				equations: local.equations.map(move),
				references: local.references.map(move),
				queries: local.queries.map((q) => {
					const p = at.get(q)!
					return { ...q, start: p, end: p, answerAt: p }
				})
			}
			return { id: el.id, scan: placed }
		})
		return { from: block.from, to: block.to, texts }
	})
}

/**
 * Where in `text` the value of an assignment written as a formula starts (its `=`), for a formula query
 * found there; -1 for any other assignment.
 */
function formulaValueStart(text: string): (assignment: Assignment) => number {
	return ({ expression, start, end }) => {
		if (!expression.startsWith('=')) return -1
		const at = text.indexOf(expression, start)
		return at !== -1 && at < end ? at : -1
	}
}

/** A calculation found in a line, placed in the note. */
function toQuery(match: NonNullable<ReturnType<typeof findQuery>>, lineStart: number): Query {
	return {
		expression: match.expression,
		start: lineStart + match.expressionStart,
		end: lineStart + match.equals + 1,
		answerAt: lineStart + match.answerAt,
		needsSpace: match.needsSpace,
		...(match.refused !== undefined && { refused: match.refused })
	}
}

/** A `=` formula found in a line, placed in the note. */
function toFormulaQuery(match: FormulaMatch, lineStart: number): Query {
	return {
		expression: match.expression,
		start: lineStart + match.expressionStart,
		end: lineStart + match.end,
		answerAt: lineStart + match.answerAt,
		needsSpace: match.needsSpace,
		formula: true,
		withEquals: match.withEquals,
		written: match.written,
		...(match.refused !== undefined && { refused: match.refused })
	}
}

/** Character offsets [from, to) of lines `lineStart` to `lineEnd` (inclusive, 0-based), including the last newline. */
export function lineRange(text: string, lineStart: number, lineEnd: number): [number, number] {
	let line = 0
	let from = lineStart === 0 ? 0 : -1
	for (let i = 0; i < text.length; i++) {
		if (text[i] !== '\n') continue
		if (line === lineEnd) return [from, i + 1]
		line++
		if (line === lineStart) from = i + 1
	}
	return [from === -1 ? text.length : from, text.length]
}
