/** The maths worker's whole code (libraries included) as one script's text; built by `scripts/math-worker.ts`. */
declare module 'virtual:math-worker' {
	const source: string
	export default source
}

/** Every `engines/jobs/*.ts` file's default export, generated when the worker is bundled. */
declare module 'math-worker:jobs' {
	const tables: readonly import('./serve').JobTable[]
	export default tables
}
