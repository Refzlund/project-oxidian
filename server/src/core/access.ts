import type { Level } from '@oxidian/protocol';
import { adminOnly, classifyPath } from '@oxidian/paths';
import type { FileRow } from './rows';

export interface Reader {
	person: string;
	admin: boolean;
}

/**
 * Who may do what with a file, given what `access` stores for this reader (`stored`, worked out by the sharing
 * service from rules, `Private`, embeds and the waits):
 * - personal files (settings, trash) belong to their person alone;
 * - the owner always edits their own file;
 * - shared plugin code and shared config are read-only except for admins.
 */
export function levelFor(reader: Reader, file: Pick<FileRow, 'scope' | 'owner' | 'path'>, configDir: string, stored: Level | null): Level {
	if (file.scope === 'person') return file.owner === reader.person ? 'edit' : 'hidden';
	if (file.owner === reader.person) return 'edit';
	const level = stored ?? 'hidden';
	if (level === 'edit' && adminOnly(classifyPath(file.path, { configDir })) && !reader.admin) return 'read';
	return level;
}

/** Whether a reader may create or change a file at this path. */
export function mayWritePath(reader: Reader, path: string, configDir: string): boolean {
	return reader.admin || !adminOnly(classifyPath(path, { configDir }));
}
