import * as Y from 'yjs';
import { merge3 } from '@oxidian/content';

/** The one shared type every note document holds. */
export const TEXT_KEY = 'content';

export const textOf = (doc: Y.Doc): Y.Text => doc.getText(TEXT_KEY);

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/** The smallest single replacement that turns `from` into `to`, never cutting a surrogate pair. */
export function textDiff(from: string, to: string): { at: number; remove: number; insert: string } | null {
	if (from === to) return null;
	let start = 0;
	const max = Math.min(from.length, to.length);
	while (start < max && from.charCodeAt(start) === to.charCodeAt(start)) start++;
	if (start > 0 && isHigh(from.charCodeAt(start - 1))) start--;
	let endFrom = from.length;
	let endTo = to.length;
	while (endFrom > start && endTo > start && from.charCodeAt(endFrom - 1) === to.charCodeAt(endTo - 1)) {
		endFrom--;
		endTo--;
	}
	if (endFrom < from.length && isLow(from.charCodeAt(endFrom))) {
		endFrom++;
		endTo++;
	}
	return { at: start, remove: endFrom - start, insert: to.slice(start, endTo) };
}

/** Applies the difference between two texts to a Y.Text that currently holds `from`. */
export function applyTextDiff(ytext: Y.Text, from: string, to: string): void {
	const diff = textDiff(from, to);
	if (!diff) return;
	const run = () => {
		if (diff.remove > 0) ytext.delete(diff.at, diff.remove);
		if (diff.insert) ytext.insert(diff.at, diff.insert);
	};
	if (ytext.doc) ytext.doc.transact(run, 'disk');
	else run();
}

/** Sets a document's text to `to`, as one minimal change. */
export function setText(doc: Y.Doc, to: string, origin: unknown = 'disk'): void {
	const ytext = textOf(doc);
	const from = ytext.toString();
	const diff = textDiff(from, to);
	if (!diff) return;
	doc.transact(() => {
		if (diff.remove > 0) ytext.delete(diff.at, diff.remove);
		if (diff.insert) ytext.insert(diff.at, diff.insert);
	}, origin);
}

/** A new document's first state. */
export function freshDocument(text: string): Uint8Array {
	const doc = new Y.Doc();
	if (text) textOf(doc).insert(0, text);
	const update = Y.encodeStateAsUpdate(doc);
	doc.destroy();
	return update;
}

export function docFrom(update: Uint8Array | null): Y.Doc {
	const doc = new Y.Doc();
	if (update && update.length) Y.applyUpdate(doc, update);
	return doc;
}

export function textFromUpdate(update: Uint8Array): string {
	const doc = docFrom(update);
	const text = textOf(doc).toString();
	doc.destroy();
	return text;
}

/** Merges stored updates into one, without loading a document. */
export const mergeStored = (updates: Uint8Array[]): Uint8Array =>
	updates.length === 1 ? updates[0] : Y.mergeUpdates(updates);

/** What a peer with `stateVector` is missing from `stored`. */
export const missingFor = (stored: Uint8Array, stateVector: Uint8Array): Uint8Array =>
	Y.diffUpdate(stored, stateVector);

export const stateVectorOf = (update: Uint8Array): Uint8Array => Y.encodeStateVectorFromUpdate(update);

/** Cuts an update's bytes into parts no larger than `maxPart`. The parts mean nothing alone: join them, in order, before applying. */
export function splitUpdate(update: Uint8Array, maxPart: number): Uint8Array[] {
	if (update.length <= maxPart) return [update];
	const parts: Uint8Array[] = [];
	for (let i = 0; i < update.length; i += maxPart) parts.push(update.slice(i, i + maxPart));
	return parts;
}

export function joinParts(parts: Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let o = 0;
	for (const p of parts) {
		out.set(p, o);
		o += p.length;
	}
	return out;
}

/**
 * Offline edits onto a document that moved on without them (a new epoch, or a whole-file version):
 * merges `local` against `lastAgreed` into the target's text. On a clash the caller keeps `conflict`
 * (the local text) as a conflict copy, so nothing is lost.
 */
export function rebase(lastAgreed: string, local: string, target: Y.Doc): 'applied' | { conflict: string } {
	const current = textOf(target).toString();
	const merged = merge3(lastAgreed, local, current);
	if ('conflict' in merged) return { conflict: local };
	setText(target, merged.text, 'rebase');
	return 'applied';
}

export { Y };
export * from './segments';
export * from './records';
