/*
	──────────────────────────────
	   Note maths before note-syntax
	──────────────────────────────
	Copies the note maths modules as they were before the parser moved to `variables/note-syntax/`, from
	git, into `src/features/variables/note-syntax/base/`. The differential test runs those copies beside
	today's modules over a large corpus and requires the same answers.

	Usage: bun scripts/note-syntax-base.ts <commit>    (run from plugin/)

	→ KEY: the copies are the commit's files byte for byte except their import paths, so the "before" side
	  is version control's, never re-derived from the files under test.
	→ NOTE: imports among the copied files stay inside the copy; every other import points back at the
	  live module (the spreadsheet engine, `brace.ts`, `math/`…), which both sides share.
	→ GOTCHA: so whatever both sides call in a live module is the SAME code on both sides, and the
	  differential can't see a change there. Above all the engine's call path: the old placeholder trick
	  and the new binder both end in today's `callDefinition`, so how it hands arguments over (values,
	  thunks, trees) is graded by its own tests (`math/symbolic/symbolic.test.ts`), not by the differential.
*/

import { dirname, join, posix, relative } from 'node:path'

/** The modules copied: everything whose answers depend on the old parser. */
const copied = ['expression', 'spreadsheet-functions', 'query', 'scan', 'evaluate']

const variablesDir = 'src/features/variables'
const baseDir = join(variablesDir, 'note-syntax', 'base')

/**
 * An import path of a copied file, pointed from the copy's folder: unchanged for another copied file,
 * else at the live module the original imported.
 */
function rewritten(path: string): string {
	if (!path.startsWith('.')) return path
	const name = path.replace(/^\.\//, '')
	if (path.startsWith('./') && copied.includes(name)) return path
	const target = join(variablesDir, path)
	return relative(baseDir, target).split('\\').join(posix.sep)
}

const commit = Bun.argv[2]
if (!commit) {
	console.error('Usage: bun scripts/note-syntax-base.ts <commit>')
	process.exit(1)
}

for (const name of copied) {
	const source = await Bun.$`git show ${commit}:plugin/${variablesDir}/${name}.ts`.text()
	const body = source.replace(/(from\s+')([^']+)(')/g, (_, open: string, path: string, close: string) => `${open}${rewritten(path)}${close}`)
	const header = `// Verbatim from ${commit}:plugin/${variablesDir}/${name}.ts except import paths (scripts/note-syntax-base.ts).\n`
	const out = join(baseDir, `${name}.ts`)
	await Bun.write(out, header + body)
	console.log(`${out} (${dirname(out)})`)
}
