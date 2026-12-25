/*
	──────────────────────────────
	   What this device keeps
	──────────────────────────────
	Each device chooses, per file or folder, what of the vault it keeps: everything (`keep`, the default),
	placeholders that download when used (`demand`, "On demand"), or nothing (`skip`, "Not on this device"). Settings are this device's own: they live in
	the engine's local store and are never sent anywhere.

	→ The nearest setting wins (Arthur, 2026-12-12; see Docs/Selective sync (design).md): a folder set `skip`
	  with a subfolder set `keep` keeps that subfolder. Unlike sharing, nothing leaks either way: this only
	  decides what is on this device's disk.
	→ Paths match in any letter case, as files do on Windows and macOS.
*/

import type { DeviceMode } from '@oxidian/protocol';

/** What a device keeps of a part of the vault (declared in `protocol`, so a ready vault's join file can carry it). */
export type { DeviceMode };

/**
 * One choice: a file or folder path (no trailing slash) and its mode. The path '' is the whole vault, which every other
 * setting is nearer than: `{ path: '', mode: 'skip' }` makes a device keep nothing except what it asks for (an agent's
 * machine starts so).
 */
export interface DeviceModeSetting {
	path: string;
	mode: DeviceMode;
}

/** Whether `path` is `folder` itself or inside it, in any letter case. Everything is inside '' (the whole vault). */
export function within(path: string, folder: string): boolean {
	if (folder === '') return true;
	const p = path.toLowerCase();
	const f = folder.toLowerCase();
	return p === f || p.startsWith(f + '/');
}

/** The nearest folder that all these files are in, or null when that is the vault itself. */
export function folderOfAll(paths: readonly string[]): string | null {
	let shared: string[] | null = null;
	for (const path of paths) {
		const folders = path.split('/').slice(0, -1);
		const differs: number = (shared ?? folders).findIndex((name, i) => name !== folders[i]);
		shared = differs < 0 ? (shared ?? folders) : folders.slice(0, differs);
	}
	return shared?.join('/') || null;
}

/** The setting that decides a path: its own, else its nearest folder's, else null (kept by default). */
export function settingFor(path: string, settings: readonly DeviceModeSetting[]): DeviceModeSetting | null {
	let best: DeviceModeSetting | null = null;
	for (const s of settings) {
		if (!within(path, s.path)) continue;
		if (!best || s.path.length > best.path.length) best = s;
	}
	return best;
}

/** The mode for a path: its own setting, else its nearest folder's, else `keep`. */
export function modeFor(path: string, settings: readonly DeviceModeSetting[]): DeviceMode {
	return settingFor(path, settings)?.mode ?? 'keep';
}

/**
 * The settings after choosing `mode` for `path` (null: no own setting, so it follows its folder). A setting that
 * says the same as what it would inherit is dropped, so the list holds only real exceptions.
 */
export function withMode(settings: readonly DeviceModeSetting[], path: string, mode: DeviceMode | null): DeviceModeSetting[] {
	const clean = path.replace(/\/+$/, '');
	const others = settings.filter((s) => s.path.toLowerCase() !== clean.toLowerCase());
	if (mode === null || modeFor(clean, others) === mode) return others;
	return [...others, { path: clean, mode }];
}
