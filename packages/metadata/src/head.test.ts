import { expect, test } from 'bun:test';
import { frontmatterBlock } from './head';

test('the frontmatter block through its closing line', () => {
	expect(frontmatterBlock('---\ntags: a\nStart: 2026-12-12\n---\nbody text\n')).toBe('---\ntags: a\nStart: 2026-12-12\n---\n');
	expect(frontmatterBlock('---\r\na: 1\r\n---\r\nbody')).toBe('---\r\na: 1\r\n---\r\n');
	expect(frontmatterBlock('---\ra: 1\r---\rbody')).toBe('---\ra: 1\r---\r');
	expect(frontmatterBlock('---\na: 1\n---')).toBe('---\na: 1\n---');
	expect(frontmatterBlock('---\n---\nbody')).toBe('---\n---\n');
	// A BOM before it is part of the block, as of the note.
	expect(frontmatterBlock('\uFEFF---\na: 1\n---\nbody')).toBe('\uFEFF---\na: 1\n---\n');
});

test('as Obsidian: `...` is no closing line, and any line starting `---` is one', () => {
	expect(frontmatterBlock('---\na: 1\n...\nb\n---x rest\nbody')).toBe('---\na: 1\n...\nb\n---x rest\n');
	expect(frontmatterBlock('---\na: 1\n----\nbody')).toBe('---\na: 1\n----\n');
	expect(frontmatterBlock('---\r\na: 1\r\n...\r\nbody')).toBe('');
});

test('none, or one that never closes, is empty', () => {
	expect(frontmatterBlock('just a body\n---\n')).toBe('');
	expect(frontmatterBlock('---\na: 1\nno end\n')).toBe('');
	expect(frontmatterBlock('')).toBe('');
	expect(frontmatterBlock('---')).toBe('');
	expect(frontmatterBlock(' ---\na: 1\n---\n')).toBe('');
	expect(frontmatterBlock('--- \na: 1\n---\n')).toBe('');
	expect(frontmatterBlock('\uFEFF\uFEFF---\na: 1\n---\n')).toBe('');
});
