/*
	The licence texts of the packages built into a file, for the top of that file: their licences ask that the text goes
	along with every copy, and minifying drops the comments that would say it.
*/
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

/** A package's folder in the path of one of its files, the innermost when packages hold packages. */
const PACKAGE = /^.*[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+/;

/**
 * @description One comment with the name, version and licence text of every npm package in a build.
 * @param files - every file that went into it (`Bun.build`'s `metafile`), relative to the current folder or absolute
 * @returns the comment, kept by minifiers; packages in the order of their names, so the same build gives the same text
 * @throws for a package without a licence text: it can't be handed out until someone has looked at it
 */
export async function licenceTexts(files: Iterable<string>): Promise<string> {
	const folders = new Set([...files].flatMap((file) => PACKAGE.exec(file)?.[0] ?? []));
	const texts = new Map<string, string>();
	for (const folder of folders) {
		const { name, version } = (await Bun.file(join(folder, 'package.json')).json()) as { name: string; version: string };
		const file = (await readdir(folder)).find((f) => /^licen[cs]e(\.(md|txt))?$/i.test(f));
		if (!file) throw new Error(`${name} ${version} has no licence text in its package, and it is built in.`);
		texts.set(`${name} ${version}`, (await Bun.file(join(folder, file)).text()).trim());
	}
	const all = [...texts].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, text]) => `${name}\n\n${text}`);
	const rule = `\n\n${'-'.repeat(70)}\n\n`;
	return `/*!\nThis file holds these packages:\n\n${all.join(rule).replaceAll('*/', '* /').replaceAll('\r\n', '\n')}\n*/\n`;
}
