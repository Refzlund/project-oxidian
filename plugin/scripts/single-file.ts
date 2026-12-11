/*
	Obsidian installs a plugin as `main.js` (with its manifest and styles, which the build doesn't
	write), so any other file the build writes (a chunk from a dynamic `import()`, an emitted asset)
	would be missing at runtime, and nothing else would notice until a user hit the code path. The
	build fails instead (`install-into-vault.ts`).
*/

/**
 * @description Lists the files in a build's output folder other than `main.js`.
 * @param outDir - the build's output folder
 * @returns their paths relative to `outDir`, with `/`, sorted; empty when the build is a single file
 */
export function strayFiles(outDir: string): string[] {
	const files = [...new Bun.Glob('**/*').scanSync({ cwd: outDir, dot: true })]
	return files
		.map((path) => path.replaceAll('\\', '/'))
		.filter((path) => path !== 'main.js')
		.sort()
}
