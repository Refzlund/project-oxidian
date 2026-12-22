import { OXIDIAN_PLUGIN_ID, PROTOCOL_VERSION } from '@oxidian/protocol';
import { MARKS_ITS_UPDATES, type MemoryFs } from '@oxidian/sync-client';
import type { DeviceState } from './kill-at-every-step';

/** Made-up builds of a plugin on a test device's disk, and what is wrong with a disk that should hold one. */

export const PLUGINS = '.obsidian/plugins';
export const OWN = `${PLUGINS}/${OXIDIAN_PLUGIN_ID}`;
export const LIST = '.obsidian/community-plugins.json';
export const CODE = ['main.js', 'manifest.json', 'styles.css'] as const;

/** A plugin's code files by name. */
export type Build = Record<string, string | undefined>;

/** @description One build of the plugin in `dir`, telling versions apart in every file. Of Oxidian: one that marks what its updater writes. */
export const build = (version: string, dir = OWN): Build => ({
	'main.js': `main ${version} ${MARKS_ITS_UPDATES}`,
	'manifest.json': JSON.stringify({ id: dir.slice(PLUGINS.length + 1), version, oxidianProtocol: PROTOCOL_VERSION }),
	'styles.css': `.v${version}{}`
});

/** @description A build of Oxidian up to 0.8.1, whose updater writes its files without a word to sync. */
export const oldBuild = (version: string): Build => ({ ...build(version), 'main.js': `main ${version}` });

/** @description Writes a build over the plugin in `dir`, as a computer's `bun run build` does. */
export function install(d: { fs: MemoryFs }, version: string | Build, dir = OWN): void {
	for (const [name, text] of Object.entries(typeof version === 'string' ? build(version, dir) : version)) d.fs.put(`${dir}/${name}`, text!);
}

/** @description The state with Oxidian's code files replaced by the build `with_`, as by an app beside Obsidian. */
export function restore(from: DeviceState, with_: Build): DeviceState {
	const files = new Map(from.files);
	for (const [name, text] of Object.entries(with_)) files.set(`${OWN}/${name}`, { bytes: new TextEncoder().encode(text), mtime: Date.now() });
	return { files, data: structuredClone(from.data) };
}

/** @description The plugin's code as it is on a disk. */
export const code = (fs: MemoryFs, dir = OWN): Build => Object.fromEntries(CODE.map((name) => [name, fs.text(`${dir}/${name}`)]));

/** @description Why Obsidian couldn't load the plugin in `dir`, or null when it can (`readManifest`, `loadPlugin` in 1.15.1). */
export function broken(fs: MemoryFs, dir = OWN): string | null {
	const manifest = fs.text(`${dir}/manifest.json`);
	if (manifest === undefined) return 'no manifest.json';
	try {
		if (!(JSON.parse(manifest) as { id?: string }).id) return 'manifest.json names no plugin';
	} catch {
		return "manifest.json can't be read";
	}
	return fs.text(`${dir}/main.js`) ? null : 'no main.js';
}

/** @description What's wrong with a disk that should hold exactly the build `version`, nothing beside it and nothing in staging. */
export function notJust(fs: MemoryFs, version: string | Build, dir = OWN): string[] {
	const paths = [...fs.files.keys()];
	const now = JSON.stringify(code(fs, dir));
	return [
		...(now === JSON.stringify(typeof version === 'string' ? build(version, dir) : version) ? [] : [`holds ${now}`]),
		...paths.filter((p) => p.startsWith(`${dir}/`) && !CODE.some((name) => p === `${dir}/${name}`)).map((p) => `left ${p}`),
		...paths.filter((p) => p.startsWith('.oxidian/staging/')).map((p) => `left ${p}`)
	];
}
