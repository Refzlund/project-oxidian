/*
	──────────────────────────────
	   A vault on disk, as Obsidian shows it
	──────────────────────────────
	The engine's `VaultFs` over a real folder, doing what the plugin's ObsidianVaultFs does through Obsidian's
	desktop adapter (plugin/src/features/sync/vault-fs.ts; design setup-sync.md §2), so a test can start a real
	engine on the folder setup wrote and see what Oxidian's first start would do there.

	→ KEY: what makes it faithful, each from Obsidian's app.js as the design cites it: `readText` is
	  `readFile(path, 'utf8')`, which keeps a leading U+FEFF (MemoryFs's TextDecoder strips it); `writeText` is
	  `writeFile(path, text, 'utf8')`; `stat` reports `Math.round(mtimeMs)`; `list` skips the plugin's
	  `*.oxidian-part` temp files and never enters `.git` or `node_modules`; `write` goes through a temp file
	  renamed into place.
	→ KEY: every change the engine makes outside its own `.oxidian/` folder is recorded in `writes`
	  (`<method> <path>`), so a test can say "nothing was written".
*/
import { createReadStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { LANDING_TRIES, sameStat } from '../../packages/sync-client/src/landing';
import type { Entry, Landing, Stat, VaultFs } from '../../packages/sync-client/src/ports';

/** The plugin's temp suffix (vault-fs.ts `TEMP_SUFFIX`), which its `list` skips. */
const TEMP_SUFFIX = '.oxidian-part';

/** Obsidian's trash folder inside the vault (`trashLocal`). */
const TRASH = '.trash';

export class DiskFs implements VaultFs {
	/** Every change outside `.oxidian/`, as `<method> <path>`, in order. */
	readonly writes: string[] = [];
	private repos: string[] = [];

	/** @param root - the vault's folder */
	constructor(readonly root: string) {}

	/** @description A vault path's place on disk. */
	private at(path: string): string {
		return join(this.root, ...path.split('/'));
	}

	/** @description Records a change the engine made, unless it is in its own folder. */
	private wrote(method: string, path: string): void {
		if (!path.startsWith('.oxidian/')) this.writes.push(`${method} ${path}`);
	}

	gitRepos(): string[] {
		return this.repos;
	}

	async isRepo(folder: string): Promise<boolean> {
		return (await readdir(this.at(folder)).catch((): string[] => [])).includes('.git');
	}

	async list(): Promise<Entry[]> {
		const out: Entry[] = [];
		const repos: string[] = [];
		const walk = async (dir: string): Promise<void> => {
			const entries = await readdir(dir ? this.at(dir) : this.root, { withFileTypes: true });
			if (dir && entries.some((e) => e.name === '.git')) {
				repos.push(dir);
				return;
			}
			for (const entry of entries) {
				const path = dir ? `${dir}/${entry.name}` : entry.name;
				if (entry.isDirectory()) {
					if (entry.name !== '.git' && entry.name !== 'node_modules') await walk(path);
				} else if (entry.isFile() && !entry.name.endsWith(TEMP_SUFFIX)) {
					const found = await this.stat(path);
					if (found) out.push({ path, ...found });
				}
			}
		};
		await walk('');
		this.repos = repos;
		return out;
	}

	async stat(path: string): Promise<Stat | null> {
		const found = await stat(this.at(path)).catch((e: NodeJS.ErrnoException) => {
			if (e.code === 'ENOENT') return null;
			throw e;
		});
		return found?.isFile() ? { size: found.size, mtime: Math.round(found.mtimeMs) } : null;
	}

	async *read(path: string): AsyncIterable<Uint8Array> {
		for await (const piece of createReadStream(this.at(path), { highWaterMark: 4 * 1024 * 1024 })) yield new Uint8Array(piece as Buffer);
	}

	readText(path: string): Promise<string> {
		return readFile(this.at(path), 'utf8');
	}

	async write(path: string, pieces: AsyncIterable<Uint8Array>, where?: () => Promise<Landing | null>): Promise<string | null> {
		const target = this.at(path);
		await mkdir(dirname(target), { recursive: true });
		const parts: Uint8Array[] = [];
		for await (const piece of pieces) parts.push(piece.slice());
		const temp = target + TEMP_SUFFIX;
		await writeFile(temp, Buffer.concat(parts));
		for (let i = 0; i < LANDING_TRIES; i++) {
			const to = where ? await where() : { path, over: await this.stat(path) };
			if (!to) {
				await rm(temp, { force: true });
				return null;
			}
			if (!sameStat(await this.stat(to.path), to.over)) continue;
			this.wrote('write', to.path);
			await rm(this.at(to.path), { force: true });
			await rename(temp, this.at(to.path));
			return to.path;
		}
		throw new Error(`${path} kept changing`);
	}

	async writeText(path: string, text: string): Promise<void> {
		this.wrote('writeText', path);
		const target = this.at(path);
		await mkdir(dirname(target), { recursive: true });
		await writeFile(target, text, 'utf8');
	}

	async replaceText(path: string, expected: string | null, text: string): Promise<boolean> {
		const now = (await this.stat(path)) ? await this.readText(path) : null;
		if (now !== expected) return false;
		await this.writeText(path, text);
		return true;
	}

	async rename(from: string, to: string): Promise<void> {
		this.wrote('rename', `${from} -> ${to}`);
		await mkdir(dirname(this.at(to)), { recursive: true });
		await rename(this.at(from), this.at(to));
	}

	async remove(path: string, trash: boolean): Promise<void> {
		this.wrote('remove', path);
		const target = this.at(path);
		if (!(await this.stat(path))) return;
		if (!trash) return rm(target, { force: true });
		const inTrash = join(this.root, TRASH, path.split('/').pop()!);
		await mkdir(dirname(inTrash), { recursive: true });
		await rename(target, inTrash);
	}

	async removeEmptyFolders(path: string): Promise<void> {
		const target = this.at(path);
		const entries = await readdir(target, { withFileTypes: true }).catch(() => null);
		if (!entries) return;
		for (const entry of entries) if (entry.isDirectory()) await this.removeEmptyFolders(`${path}/${entry.name}`);
		if ((await readdir(target)).length === 0) {
			this.wrote('rmdir', path);
			await rmdir(target);
		}
	}
}
