import { describe, expect, test } from 'bun:test';
import { parseLine, serializeLine, type MessageLine } from './lines';
import { rewriteLinks, rewriteLinksInText } from './links';

const rename = (text: string) => rewriteLinksInText(text, 'Projects/Old plan.md', 'Projects/New plan.md');

describe('wikilinks', () => {
	test('by name, by path, with or without .md, keeping the form', () => {
		expect(rename('see [[Old plan]]')).toBe('see [[New plan]]');
		expect(rename('see [[Old plan.md]]')).toBe('see [[New plan.md]]');
		expect(rename('see [[Projects/Old plan]]')).toBe('see [[Projects/New plan]]');
		expect(rename('see [[Projects/Old plan.md]]')).toBe('see [[Projects/New plan.md]]');
	});

	test('headings, block references, aliases, embeds and table pipes are kept', () => {
		expect(rename('[[Old plan#Budget|the plan]] ![[Old plan#^b1]] [[Old plan\\|alias]]')).toBe('[[New plan#Budget|the plan]] ![[New plan#^b1]] [[New plan\\|alias]]');
	});

	test('case-insensitive, as Obsidian resolves links', () => expect(rename('[[old PLAN]]')).toBe('[[New plan]]'));

	test('other files, and a name in another folder by path, are left alone', () => {
		expect(rename('[[Old plans]] [[Other/Old plan]] [[Old]]')).toBe('[[Old plans]] [[Other/Old plan]] [[Old]]');
	});

	test('a move to another folder: a bare-name link still resolves and stays as it was', () => {
		const moved = (text: string) => rewriteLinksInText(text, 'Projects/Old plan.md', 'Archive/Old plan.md');
		expect(moved('[[Old plan]] [[Projects/Old plan|p]]')).toBe('[[Old plan]] [[Archive/Old plan|p]]');
	});

	test('non-Markdown files keep their extension', () =>
		expect(rewriteLinksInText('![[Paper.pdf#page=3]]', 'Papers/Paper.pdf', 'Papers/Study.pdf')).toBe('![[Study.pdf#page=3]]'));
});

describe('Markdown links', () => {
	test('encoded, angle-bracketed, with a heading, by name', () => {
		expect(rename('[a](Projects/Old%20plan.md)')).toBe('[a](Projects/New%20plan.md)');
		expect(rename('[a](<Projects/Old plan.md#Budget>)')).toBe('[a](<Projects/New plan.md#Budget>)');
		expect(rename('[a](Old%20plan.md#Budget)')).toBe('[a](New%20plan.md#Budget)');
		expect(rename('![img](Old%20plan.md)')).toBe('![img](New%20plan.md)');
	});

	test('URLs, other files and broken escapes are left alone', () => {
		const text = '[a](https://x.com/Old%20plan.md) [b](Other.md) [c](Old%25%plan.md)';
		expect(rename(text)).toBe(text);
	});
});

describe('rewriteLinks on a stored line', () => {
	const line: MessageLine = { id: 'm1', type: 'message', thread: 't1', by: 'a', name: 'A', at: '1', text: 'see [[Old plan]] <b>' };

	test('rewrites a message line and writes it back escaped', () => {
		const out = rewriteLinks(serializeLine(line), 'Projects/Old plan.md', 'Projects/New plan.md');
		expect(out).toBe(serializeLine({ ...line, text: 'see [[New plan]] <b>' }));
		expect(out).not.toContain('<');
		expect(parseLine(out)).toEqual({ ...line, text: 'see [[New plan]] <b>' });
	});

	test('unchanged lines, other kinds and junk come back as the same string', () => {
		const other = serializeLine({ ...line, text: 'nothing here' });
		expect(rewriteLinks(other, 'Projects/Old plan.md', 'Projects/New plan.md')).toBe(other);
		const thread = '{"id":"Old plan","type":"thread","by":"a","name":"[[Old plan]]","at":"1"}';
		expect(rewriteLinks(thread, 'Projects/Old plan.md', 'Projects/New plan.md')).toBe(thread);
		expect(rewriteLinks('junk [[Old plan]]', 'Projects/Old plan.md', 'Projects/New plan.md')).toBe('junk [[Old plan]]');
	});
});
