/*
	Writes examples/examples.props.json: each example's frontmatter parsed by the SERVER's reader
	(packages/metadata). The app's Kotlin port gets properties from the server already parsed, so its
	tests read this file instead of parsing YAML themselves. Only inputs are generated here — the
	expected results in examples.json stay hand-written.

	Run: bun scripts/props-sidecar.ts   (examples.test.ts fails when the file is stale)
*/
import { readFacts } from '@oxidian/metadata';

/** Parses one frontmatter text the way the server does. */
export function parseProps(frontmatter: string): Record<string, unknown> {
	const facts = readFacts('example.md', `---\n${frontmatter}\n---\n`);
	if (!facts.ok) throw new Error(`frontmatter didn't parse: ${frontmatter}`);
	return facts.value.properties as Record<string, unknown>;
}

/** Every frontmatter text in the table, mapped to its parsed properties. */
export async function buildSidecar(): Promise<Record<string, Record<string, unknown>>> {
	const examples = await Bun.file(new URL('../examples/examples.json', import.meta.url)).json();
	const out: Record<string, Record<string, unknown>> = {};
	for (const ex of [...examples.events, ...examples.reminders, ...examples.deadlines]) {
		out[ex.frontmatter] = parseProps(ex.frontmatter);
		if (ex.settings) out[ex.settings] = parseProps(ex.settings);
	}
	return out;
}

if (import.meta.main) {
	await Bun.write(new URL('../examples/examples.props.json', import.meta.url), JSON.stringify(await buildSidecar(), null, '\t') + '\n');
	console.log('wrote examples/examples.props.json');
}
