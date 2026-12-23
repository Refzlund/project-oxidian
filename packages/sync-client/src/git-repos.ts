import type { Ctx } from './context';

/**
 * @description Whether a path is in a Git repository now, by the disk itself: asked right before anything of it goes up, and before
 *   anything from elsewhere is done to it here. What the last scan found isn't enough. A device that has just started has not
 *   looked yet, and reads the log first; and a clone, a worktree or a copied repository made while Obsidian runs is told of file
 *   by file, and never of its `.git`, which is hidden. Once met, the whole folder is left alone, as one a scan finds.
 * → KEY: a folder that can't be asked about isn't taken for an ordinary one: nothing of the file is touched then.
 * → NOTE: Git makes the `.git` first, other programs may not. What went up before it was there stays as it is.
 * @param plain - folders found to be none just now, for a caller with many files: each is asked about once
 * @throws when the disk won't say
 */
export async function inRepo(ctx: Pick<Ctx, 'fs' | 'gitRepos'>, path: string, plain = new Set<string>()): Promise<boolean> {
	// (Never the vault itself: one that is a repository syncs.)
	const above: string[] = [];
	for (let end = path.indexOf('/'); end > 0; end = path.indexOf('/', end + 1)) above.push(path.slice(0, end));
	if (above.some((folder) => ctx.gitRepos.includes(folder))) return true;

	const asked = above.filter((folder) => !plain.has(folder));
	const repos = await Promise.all(asked.map((folder) => ctx.fs.isRepo(folder)));
	const found = asked.find((_, i) => repos[i]);
	if (found === undefined) {
		for (const folder of asked) plain.add(folder);
		return false;
	}
	if (!ctx.gitRepos.includes(found)) ctx.gitRepos = [...ctx.gitRepos, found];
	return true;
}
