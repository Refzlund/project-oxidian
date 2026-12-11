/*
	Obsidian installs a plugin as `main.js` alone, so any other script the build writes (a chunk
	from a dynamic `import()`, say) would be missing at runtime, and nothing else would notice until a
	user hit the code path. The build fails instead (`vite.config.ts`).
*/

/**
 * @description Lists the scripts in a build's output folder other than `main.js`.
 * @param outDir - the build's output folder
 * @returns their paths relative to `outDir`, sorted; empty when the build is a single file
 */
export function strayScripts(outDir: string): string[] {
	const scripts = [...new Bun.Glob('**/*.{js,cjs,mjs}').scanSync(outDir)]
	return scripts
		.map((path) => path.replaceAll('\\', '/'))
		.filter((path) => path !== 'main.js')
		.sort()
}
