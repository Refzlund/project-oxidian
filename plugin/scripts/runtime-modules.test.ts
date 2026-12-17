import { describe, expect, test } from 'bun:test'
import { isRuntimeModule, unprovidedRequires } from './runtime-modules'

describe('isRuntimeModule', () => {
	test('Obsidian’s modules and Node’s built-ins, with or without `node:` (mutant: the prefix not stripped)', () => {
		for (const id of ['obsidian', 'electron', '@codemirror/view', '@lezer/common', 'fs', 'node:fs', 'path']) expect(isRuntimeModule(id)).toBe(true)
	})

	test('nothing else: workspace packages, npm packages, look-alikes (mutant: a prefix match on strings)', () => {
		for (const id of ['@oxidian/comments/section', 'svelte', 'obsidian-extra', 'node:nope', 'electron/main']) expect(isRuntimeModule(id)).toBe(false)
	})
})

describe('unprovidedRequires', () => {
	test('names each missing module once, in order, whatever the quotes (mutant: duplicates kept; one quote kind read)', () => {
		const code = `require("obsidian");require('@oxidian/a');x=require( "fs" );require(\`@oxidian/b\`);require("@oxidian/a")`
		expect(unprovidedRequires(code)).toEqual(['@oxidian/a', '@oxidian/b'])
	})

	test('a build needing only what Obsidian provides has none', () => {
		expect(unprovidedRequires('const o=require("obsidian"),v=require("@codemirror/view"),f=require("fs")')).toEqual([])
	})

	test('a name that only ends in "require" is not a require (mutant: no word boundary)', () => {
		expect(unprovidedRequires('myrequire("@oxidian/a")')).toEqual([])
	})
})
