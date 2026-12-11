/*
	──────────────────────────────
	  Headless maths editor measurements
	──────────────────────────────
	What the maths editor costs on first use, measured in Bun on happy-dom (JavaScriptCore and a DOM
	without layout: treat the figures as relative, to compare the options, not as what Obsidian shows):
	- loading MathLive (parsing and evaluating its browser build, in a fresh process);
	- making a maths field against drawing the same formula as static markup, per formula, for a
	  note with many formulas.

	  bun scripts/measure-maths-editor.ts            # the table
	  bun scripts/measure-maths-editor.ts --load     # one process's load time, as JSON (used by the above)
*/

import { importMathLive, settle, useTestDom, window } from '../src/features/maths-editor/test-dom'

/** How many fresh processes the load time is the median of, and how many formulas the per-formula figures use. */
const runs = 7
const formulas = 200

const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1]

/**
 * @description Times loading MathLive in this process (the first time only).
 * @returns milliseconds from `import()` to the module being ready
 */
async function loadOnce(): Promise<number> {
	useTestDom()
	const start = performance.now()
	await importMathLive()
	return performance.now() - start
}

/**
 * @description Times making `formulas` fields and `formulas` static drawings of a typical formula.
 * @returns milliseconds per formula for each
 */
async function perFormula(): Promise<{ fieldMs: number; staticMs: number }> {
	useTestDom()
	const { loadMathRuntime } = await import('../src/features/maths-editor/mathlive-runtime')
	const runtime = await loadMathRuntime(importMathLive, '')
	const doc = window.document as unknown as Document
	const latex = '\\int_0^1 \\frac{x^2+1}{\\sqrt{x}}\\,\\mathrm{d}x'

	let start = performance.now()
	for (let i = 0; i < formulas; i++) {
		const field = runtime.createField(doc, { display: false, phone: false })
		field.value = latex
		doc.body.appendChild(field)
	}
	await settle()
	const fieldMs = (performance.now() - start) / formulas

	start = performance.now()
	for (let i = 0; i < formulas; i++) {
		const span = doc.createElement('span')
		span.innerHTML = runtime.mathlive.convertLatexToMarkup(latex)
		doc.body.appendChild(span)
	}
	const staticMs = (performance.now() - start) / formulas
	return { fieldMs, staticMs }
}

if (process.argv.includes('--load')) {
	console.log(JSON.stringify({ loadMs: await loadOnce() }))
	process.exit(0)
}

const loads: number[] = []
for (let i = 0; i < runs; i++) {
	const out = await Bun.$`bun ${import.meta.path} --load`.text()
	loads.push(JSON.parse(out.trim().split('\n').at(-1)!).loadMs)
}
const { fieldMs, staticMs } = await perFormula()
console.log(`Loading MathLive (median of ${runs} fresh processes): ${median(loads).toFixed(1)} ms`)
console.log(`Per formula, ${formulas} formulas: a maths field ${fieldMs.toFixed(2)} ms, static markup ${staticMs.toFixed(2)} ms`)
process.exit(0)
