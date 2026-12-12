import { expect, test } from 'bun:test';
import { frontmatterBlock } from './head';

test('the frontmatter block through its closing line', () => {
	expect(frontmatterBlock('---\ntags: a\nStart: 2026-12-12\n---\nbody text\n')).toBe('---\ntags: a\nStart: 2026-12-12\n---\n');
	expect(frontmatterBlock('---\r\na: 1\r\n...\r\nbody')).toBe('---\r\na: 1\r\n...\r\n');
	expect(frontmatterBlock('---\na: 1\n---')).toBe('---\na: 1\n---');
});

test('none, or one that never closes, is empty', () => {
	expect(frontmatterBlock('just a body\n---\n')).toBe('');
	expect(frontmatterBlock('---\na: 1\nno end\n')).toBe('');
	expect(frontmatterBlock('')).toBe('');
	expect(frontmatterBlock(' ---\na: 1\n---\n')).toBe('');
});
