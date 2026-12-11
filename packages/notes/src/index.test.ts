import { describe, expect, test } from 'bun:test';
import {
	docFrom,
	freshDocument,
	joinParts,
	mergeStored,
	missingFor,
	rebase,
	setText,
	splitUpdate,
	stateVectorOf,
	textDiff,
	textFromUpdate,
	textOf,
	Y
} from './index';

describe('textDiff', () => {
	test('a middle edit', () => expect(textDiff('hello world', 'hello brave world')).toEqual({ at: 6, remove: 0, insert: 'brave ' }));
	test('same text', () => expect(textDiff('a', 'a')).toBeNull());
	test('never splits an emoji', () => {
		const d = textDiff('a😀b', 'a😃b')!;
		expect(d.at).toBe(1);
		expect(d.remove).toBe(2);
		expect(d.insert).toBe('😃');
	});
});

describe('documents', () => {
	test('fresh document round trip', () => expect(textFromUpdate(freshDocument('Hi\n'))).toBe('Hi\n'));

	test('two replicas converge through merged updates', () => {
		const base = freshDocument('one\ntwo\n');
		const a = docFrom(base);
		const b = docFrom(base);
		setText(a, 'one!\ntwo\n');
		setText(b, 'one\ntwo?\n');
		const ua = Y.encodeStateAsUpdate(a);
		const ub = Y.encodeStateAsUpdate(b);
		const merged = mergeStored([base, ua, ub]);
		expect(textFromUpdate(merged)).toBe('one!\ntwo?\n');
		const missing = missingFor(merged, Y.encodeStateVector(a));
		Y.applyUpdate(a, missing);
		expect(textOf(a).toString()).toBe('one!\ntwo?\n');
		expect(stateVectorOf(merged)).toEqual(Y.encodeStateVector(a));
	});

	test('split and join parts', () => {
		const u = freshDocument('x'.repeat(10_000));
		const parts = splitUpdate(u, 1000);
		expect(parts.length).toBeGreaterThan(1);
		expect(joinParts(parts)).toEqual(u);
	});

	test('rebase merges offline edits, or returns the local text on a clash', () => {
		const target = docFrom(freshDocument('a\nb\nc\n'));
		setText(target, 'a\nb\nC\n');
		expect(rebase('a\nb\nc\n', 'A\nb\nc\n', target)).toBe('applied');
		expect(textOf(target).toString()).toBe('A\nb\nC\n');
		expect(rebase('A\nb\nC\n', 'A\nb\nX\n', docFrom(freshDocument('A\nb\nY\n')))).toEqual({ conflict: 'A\nb\nX\n' });
	});
});
