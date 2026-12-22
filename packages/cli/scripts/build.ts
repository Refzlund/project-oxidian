/*
	Builds the `oxidian` program into one file that Node and Bun run, for the server to hand out (`/agent/oxidian.mjs`,
	server/scripts/bundle.ts) and for tests:

	  bun scripts/build.ts <file>
*/
import { sha256 } from '@oxidian/content';
import { SERVER_VERSION, utf8 } from '@oxidian/protocol';
import { licenceTexts } from './licences';

/** The built program: its code, and the SHA-256 of that code in lower-case hex. */
export interface BuiltProgram {
	code: string;
	hash: string;
}

/**
 * @description Bundles `src/main.ts` with everything it uses, minified, as an ES module with a `node` first line and the
 *   licence texts of what is in it.
 * @returns the code; its version is the server's, since a server only ever hands out the program built with it
 * @throws AggregateError with the bundler's messages; for a package without a licence text (`licenceTexts`)
 */
export async function buildProgram(): Promise<BuiltProgram> {
	const result = await Bun.build({
		entrypoints: [new URL('../src/main.ts', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')],
		target: 'node',
		format: 'esm',
		minify: true,
		sourcemap: 'none',
		metafile: true,
		define: { OXIDIAN_VERSION: JSON.stringify(SERVER_VERSION) }
	});
	if (!result.success) throw new AggregateError(result.logs, 'building the oxidian program failed');
	const built = (await result.outputs[0].text()).replace(/^#!.*\n/, '');
	const code = `#!/usr/bin/env node\n${await licenceTexts(Object.keys(result.metafile!.inputs))}${built}`;
	return { code, hash: await sha256(utf8.encode(code)) };
}

if (import.meta.main) {
	const out = process.argv[2];
	if (!out) throw new Error('usage: bun scripts/build.ts <file>');
	const { code, hash } = await buildProgram();
	await Bun.write(out, code);
	console.log(`oxidian ${SERVER_VERSION}: ${code.length} characters, sha256 ${hash}, in ${out}`);
}
