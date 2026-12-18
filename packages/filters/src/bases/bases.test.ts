import { describe, expect, test } from 'bun:test';
import type { FileFacts } from '@oxidian/protocol';
import { FilterEvalError, type FilterFile } from '../evaluate';
import { formulaValues, matchesLenient, parseFilter, skippedLeaves, WorkBudget, type FilterVault } from '../index';
import { Entry, Evaluation, evaluateBases } from './evaluate';
import { parseBases } from './parse';
import { plain, PLAIN_MAX } from './plain';
import { BasesError, BValue, ListValue, TextValue } from './values';
import { metered } from './work';

/*
	The oracle: Bases expressions with the value Obsidian 1.15.1 gives, each worked out BY HAND from its app
	bundle's code (Bases registry, value classes, evaluator, getFirstLinkpathDest) and help pages, never by
	running Obsidian. A value is written `Type:text` (its type name and Obsidian's toString), or `throws` where
	Obsidian itself throws (its view then leaves the file out), or `unsure` where the server can't be sure.

	Now is 2026-12-09 12:00 UTC, 13:00 in the reader's zone (UTC+1 in December).
*/

const facts = (over: Partial<FileFacts> = {}): FileFacts => ({ properties: {}, tags: [], links: [], embeds: [], hasCode: false, ...over });
const file = (path: string, over: Partial<FileFacts> = {}, extra: Partial<FilterFile> = {}): FilterFile => ({ path, facts: facts(over), ...extra });
/** A note with its text: its frontmatter, every value in quotes as Obsidian writes a link property. */
const note = (path: string, over: Partial<FileFacts> = {}): FilterFile => {
	const lines = Object.entries(over.properties ?? {}).map(([key, v]) => `${key}: ${JSON.stringify(v)}`);
	return file(path, over, { text: () => `---\n${lines.join('\n')}\n---\n` });
};

const NOW = Date.UTC(2026, 11, 9, 12);
/** Copenhagen in 2026: UTC+2 from 29 March 01:00 UTC to 25 October 01:00 UTC, else UTC+1. */
const copenhagen = (at: number) => (at >= Date.UTC(2026, 2, 29, 1) && at < Date.UTC(2026, 9, 25, 1) ? 120 : 60);

/** Dinner's text: its links as both parsers read them (frontmatter shortened to the links). */
const DINNER_TEXT = '---\nFor: "[[Malte Arthur Refslund|Arthur]]"\nSecret: "[[Secret Plan]]"\n---\nCook from [[Notes/Recipe]].\n\n![[cat.png]]\n';

const DINNER = file(
	'Calendar/Dinner.md',
	{
		properties: {
			Title: 'Dinner with Mum',
			Count: 3,
			Price: 12.5,
			Done: false,
			Start: '2026-12-09T18:30',
			Day: '2026-12-24',
			Born: '1960-03-02',
			For: '[[Malte Arthur Refslund|Arthur]]',
			Site: 'https://example.org/x',
			Owners: ['Arthur', 'Basia'],
			Nums: [3, 1, 2],
			Dates: ['2026-01-05', '2025-12-31'],
			Meta: { a: 1, B: 'x' },
			tags: ['family', 'food/dinner'],
			Empty: '',
			Nested: [[1, 2], [3]],
			Mixed: [1, 'a', 2],
			Secret: '[[Secret Plan]]'
		},
		tags: ['family', 'food/dinner'],
		links: ['Malte Arthur Refslund', 'Secret Plan', 'Notes/Recipe'],
		embeds: ['cat.png']
	},
	{ size: 120, mtime: Date.UTC(2026, 11, 1, 9, 15), text: () => DINNER_TEXT }
);

const MALTE = file('Info/People/Malte Arthur Refslund.md', { properties: { Born: '1990-05-17' } }, { text: () => '---\nBorn: 1990-05-17\n---\n' });
const BARBARA = file('Info/People/Barbara.md', {}, { text: () => '' });
const FAMILY_BASE = file('Info/People/Family.base', { properties: { formulas: {} } });

/**
 * A vault for tests: every file listed, `hidden` ones answered as the server answers them for a reader who may
 * not see them, which is as if they weren't there.
 */
function vaultOf(files: FilterFile[], hidden: string[] = []): FilterVault {
	const seen = files.filter((f) => !hidden.includes(f.path));
	return {
		named: (name) => seen.filter((f) => f.path.slice(f.path.lastIndexOf('/') + 1).toLowerCase() === name).map((f) => f.path),
		file: (path) => seen.find((f) => f.path === path) ?? null
	};
}

const VAULT = vaultOf([DINNER, MALTE, BARBARA, FAMILY_BASE]);

const FORMULAS = {
	age: 'today().year - note.Born.year',
	label: 'note.Title + " (" + formula.age + ")"',
	shout: 'formula.LABEL.lower()',
	loopA: 'formula.loopB',
	loopB: 'formula.loopA',
	bad: 'number("x")',
	usesBad: 'if(true, formula.bad, 1)',
	blank: '  ',
	unreadable: 'x *** y'
};

interface Options {
	at?: FilterFile;
	vault?: FilterVault | null;
	formulas?: Record<string, unknown> | null;
	thisFile?: FilterFile | null;
	now?: number;
	offsetAt?: (instant: number) => number;
}

/** A value as the table writes it: `Type:text`. */
function show(v: BValue): string {
	return `${(v.constructor as typeof BValue).typeName}:${v.text()}`;
}

/** The table's answer for an expression: its value shown, `throws` or `unsure`. */
function value(source: string, o: Options = {}): string {
	const ev = new Evaluation({
		now: o.now ?? NOW,
		offsetAt: o.offsetAt ?? (() => 60),
		vault: o.vault === undefined ? VAULT : o.vault,
		formulas: o.formulas === undefined ? FORMULAS : o.formulas,
		thisFile: o.thisFile === undefined ? FAMILY_BASE : o.thisFile
	});
	try {
		return show(evaluateBases(parseBases(source), new Entry(o.at ?? DINNER, ev), ev));
	} catch (e) {
		if (e instanceof BasesError) return 'throws';
		if (e instanceof FilterEvalError) return 'unsure';
		throw e;
	}
}

/** Wall-clock text of an instant in UTC+1, as Obsidian writes a date-time. */
const local = (instant: number) => new Date(instant + 3_600_000).toISOString().slice(0, 19);

const ROWS: [source: string, expected: string][] = [
	// ── Globals ──
	['today()', 'Date:2026-12-09'],
	['now()', 'Date:2026-12-09T13:00:00'],
	['date("2026-12-24")', 'Date:2026-12-24'],
	['date("2026-12-24 18:30")', 'Date:2026-12-24T18:30:00'],
	['date("202612241830")', 'Date:2026-12-24T18:30:00'],
	['date("20261224")', 'Date:2026-12-24'],
	['date("Christmas")', 'Null:null'],
	['date(5)', 'throws'],
	['date(note.Missing)', 'Null:null'],
	['if(note.Count > 2, "many", "few")', 'String:many'],
	['if(false, 1)', 'Null:null'],
	['if(1)', 'throws'],
	// Not `if` as written: Obsidian's registered `if`, which wants a yes/no.
	['IF(1, 2, 3)', 'throws'],
	['IF(true, 2, 3)', 'Number:2'],
	['min(3, 1, 2)', 'Number:1'],
	['max(3, 1, 2)', 'Number:3'],
	['min(1, note.Missing)', 'Null:null'],
	['min("1")', 'throws'],
	['list(note.Count)', 'List:3'],
	['list(note.Owners)', 'List:Arthur, Basia'],
	['list(note.Missing)', 'Null:null'],
	['link("Malte Arthur Refslund", "Arthur")', 'Link:[[Malte Arthur Refslund|Arthur]]'],
	// A `[[…]]` text keeps its own display text and drops the one passed.
	['link("[[A|B]]", "C")', 'Link:[[A|B]]'],
	['link("https://x.dk", "X")', 'URL:https://x.dk'],
	['link(file)', 'Link:[[Calendar/Dinner.md]]'],
	['number("12abc")', 'Number:12'],
	['number("abc")', 'throws'],
	['number(true)', 'Number:1'],
	['number(date("2026-12-09"))', `Number:${Date.UTC(2026, 11, 8, 23)}`],
	['number([1])', 'throws'],
	['duration("2h").hours', 'Number:2'],
	['duration("PT1H30M").minutes', 'Number:90'],
	// `Day` isn't a unit (letter case counts), and the ISO form needs its `T`.
	['duration("1 Day")', 'Null:null'],
	['duration("P1D")', 'Null:null'],
	// A month from 9 December is 31 days.
	['duration("1M").days', 'Number:31'],
	['duration("1M").months', 'unsure'],
	['file("Barbara").path', 'String:Info/People/Barbara.md'],
	['file("Nobody")', 'Null:null'],
	['escapeHTML("<a & \\"b\\">")', 'String:&lt;a &amp; &quot;b&quot;&gt;'],
	['random()', 'unsure'],
	['image("x.png")', 'unsure'],
	['icon("plus")', 'unsure'],
	['html("<b>")', 'unsure'],
	['nope(1)', 'unsure'],

	// ── Any value ──
	['note.Count.toString()', 'String:3'],
	['note.Owners.toString()', 'String:Arthur, Basia'],
	['note.Day.toString()', 'String:2026-12-24'],
	['note.Start.toString()', 'String:2026-12-09T18:30:00'],
	['note.For.toString()', 'String:[[Malte Arthur Refslund|Arthur]]'],
	['file.toString()', 'String:Calendar/Dinner.md'],
	['note.Meta.toString()', 'String:{"a":"1","B":"x"}'],
	['null.toString()', 'String:null'],
	['note.Empty.isTruthy()', 'Boolean:false'],
	['note.Owners.isTruthy()', 'Boolean:true'],
	['note.For.isType("link")', 'Boolean:true'],
	['note.For.isType("String")', 'Boolean:true'],
	['note.For.isType("any")', 'Boolean:true'],
	['note.Count.isType("string")', 'Boolean:false'],
	['note.Missing.isType("null")', 'Boolean:true'],
	['note.tags.isType("list")', 'Boolean:true'],
	['note.Site.isType("url")', 'Boolean:true'],

	// ── Text ──
	['note.Title.startsWith("Dinner")', 'Boolean:true'],
	['note.Title.startsWith("dinner")', 'Boolean:false'],
	['note.Title.endsWith("Mum")', 'Boolean:true'],
	['" a ".trim()', 'String:a'],
	['"hello wORLD".title()', 'String:Hello World'],
	['"".isEmpty()', 'Boolean:true'],
	['"a-b-c".replace("-", "+")', 'String:a+b+c'],
	['"a-b-c".replace(/-/, "+")', 'String:a+b-c'],
	['"a-b".replace(/(\\w)-(\\w)/, "$2-$1")', 'String:b-a'],
	['"abc".reverse()', 'String:cba'],
	['"ABC".lower()', 'String:abc'],
	['"a, b,c".split(",")', 'List:a,  b, c'],
	['"a, b,c".split(/,\\s?/)', 'List:a, b, c'],
	['"a,b,c".split(",", 2)', 'List:a, b'],
	['note.Title.contains("WITH")', 'Boolean:true'],
	['note.Title.contains("")', 'Boolean:false'],
	['note.Title.containsAny("x", "mum")', 'Boolean:true'],
	['note.Title.containsAll("dinner", "zzz")', 'Boolean:false'],
	['"abcdef".slice(1, 3)', 'String:bc'],
	['"abcdef".slice(-2)', 'String:ef'],
	['"ab".repeat(3)', 'String:ababab'],
	['"ab".repeat(-1)', 'throws'],
	// A text or list past a million is unsure, refused before it's built, however it would be made.
	['"x".repeat(1000000).length', 'Number:1000000'],
	['"x".repeat(1000001).length', 'unsure'],
	['"ab".repeat(5000).split("").join("x".repeat(200)).length', 'unsure'],
	['escapeHTML("\\"".repeat(200000)).length', 'unsure'],
	['now().format("x".repeat(70000)).length', 'unsure'],
	['"a".repeat(10).replace("a", "x".repeat(200000)).length', 'unsure'],
	['"a".repeat(1000).replace(/a/g, "x".repeat(2000)).length', 'unsure'],
	['("a".repeat(600000).split("") + "a".repeat(600000).split("")).length', 'unsure'],
	['("x".repeat(600000) + "x".repeat(600000)).length', 'unsure'],
	['note.Title.length', 'Number:15'],
	['"abc"[1]', 'String:b'],
	['"abc".foo', 'throws'],
	// No `upper()` in Obsidian, but a plugin may add one.
	['note.Title.upper()', 'unsure'],
	['note.Title.contains(5)', 'throws'],
	['note.Title.contains(note.Missing)', 'Null:null'],

	// ── Numbers and arithmetic ──
	['note.Price.round()', 'Number:13'],
	['(1.25).round(1)', 'Number:1.3'],
	['note.Price.ceil()', 'Number:13'],
	['note.Price.floor()', 'Number:12'],
	['(-3).abs()', 'Number:3'],
	['note.Price.toFixed(2)', 'String:12.50'],
	['(1).toFixed(101)', 'throws'],
	['note.Count.isEmpty()', 'Boolean:false'],
	// No isEmpty() on yes/no or a duration in Obsidian, but a plugin may add one.
	['note.Done.isEmpty()', 'unsure'],
	['7 % 3 * 2 + 10 / 4', 'Number:4.5'],
	['1 + 2 * 3', 'Number:7'],
	// `&&` binds tighter than `||`, as in Obsidian's grammar.
	['true || false && false', 'Boolean:true'],
	['!true == false', 'Boolean:true'],
	['-note.Count', 'Number:-3'],
	['-note.Missing', 'Null:null'],
	['-"x"', 'throws'],
	['note.Count + note.Missing', 'Null:null'],
	['note.Missing + "x"', 'String:x'],
	['note.Count + "1"', 'String:31'],
	['note.Owners + "!"', 'String:Arthur, Basia!'],
	['note.Count * "2"', 'throws'],
	['!note.Missing', 'Null:null'],
	['!(note.Missing > 1)', 'Null:null'],
	['note.Missing > 1', 'Null:null'],
	['note.Count > "10"', 'Boolean:false'],
	['"10" > 9', 'Boolean:true'],
	['note.Count == "3"', 'Boolean:true'],
	['note.Empty == 0', 'Boolean:true'],
	['note.Done == "false"', 'Boolean:false'],
	['note.Missing == null', 'Boolean:true'],
	['note.Missing == ""', 'Boolean:false'],
	['true && "x"', 'Boolean:true'],
	['note.Missing || 0', 'Boolean:false'],

	// ── Lists ──
	['note.Owners.isEmpty()', 'Boolean:false'],
	['[].isEmpty()', 'Boolean:true'],
	// A new date from the list's dates has a time.
	['note.Dates.earliest()', 'Date:2025-12-31T00:00:00'],
	['note.Dates.latest()', 'Date:2026-01-05T00:00:00'],
	['note.Nums.median()', 'Number:2'],
	['note.Nums.mean()', 'Number:2'],
	['note.Nums.max()', 'Number:3'],
	['note.Nums.min()', 'Number:1'],
	['note.Nums.sum()', 'Number:6'],
	['note.Nums.stddev()', `Number:${Math.sqrt(2 / 3)}`],
	// The mean of [1, "a", 2] divides by all three items.
	['note.Mixed.mean()', 'Number:1'],
	['note.Owners.sum()', 'Null:null'],
	['note.Owners.join(" & ")', 'String:Arthur & Basia'],
	['note.Nums.reverse()', 'List:2, 1, 3'],
	['note.Nested.flat()', 'List:1, 2, 3'],
	// Grouped by text, number-like groups first in order, then the rest as met.
	['["b", "a", "b", 10, 2].unique()', 'List:2, 10, b, a'],
	['note.Owners.contains("Arthur")', 'Boolean:true'],
	['note.Owners.contains("arthur")', 'Boolean:false'],
	['note.Owners.containsAny("x", "Basia")', 'Boolean:true'],
	['note.Owners.containsAll(["Arthur", "Basia"])', 'Boolean:true'],
	['note.Owners.containsAll("Arthur", "x")', 'Boolean:false'],
	['note.Nums.slice(1)', 'List:1, 2'],
	['note.Nums.sort()', 'List:1, 2, 3'],
	// Text sorts by the device's language.
	['note.Owners.sort()', 'unsure'],
	['note.Nums.map(value * 2)', 'List:6, 2, 4'],
	['note.Nums.map(index)', 'List:0, 1, 2'],
	['note.Nums.filter(value > 1)', 'List:3, 2'],
	['note.Nums.reduce(acc + value, 0)', 'Number:6'],
	['note.Nums.reduce(acc + value)', 'throws'],
	// Not `map` as written: Obsidian's registered one, which returns the list.
	['note.Nums.MAP(value)', 'List:3, 1, 2'],
	['note.Nums[0]', 'Number:3'],
	['note.Nums[-1]', 'Number:2'],
	['note.Nums[5]', 'Null:null'],
	['note.Nums["0"]', 'throws'],
	['note.Owners.length', 'Number:2'],
	['[1, 2] + [3]', 'List:1, 2, 3'],
	// A note's date text in a list is a date, so a copy's item is that date's text.
	['note.Dates.slice(0, 1)[0].isType("date")', 'Boolean:false'],
	['note.Dates[0].isType("date")', 'Boolean:true'],

	// ── Objects ──
	['note.Meta.isEmpty()', 'Boolean:false'],
	['note.Meta.keys()', 'List:a, B'],
	['note.Meta.values()', 'List:1, x'],
	['note.Meta.map(value)', 'List:1, x'],
	['note.Meta.filter(key == "a")', 'Object:{"a":"1"}'],
	['note.Meta.b', 'String:x'],
	['note.Meta["B"]', 'String:x'],
	['note.Meta.zz', 'Null:null'],
	['note["Title"]', 'String:Dinner with Mum'],
	['Note.title', 'String:Dinner with Mum'],
	['title', 'String:Dinner with Mum'],

	// ── Regular expressions ──
	['/din+er/i.matches(note.Title)', 'Boolean:true'],
	['/^x/.matches("abc")', 'Boolean:false'],
	['/a/i.toString()', 'String:/a/i'],
	// A `g` expression carries state from file to file in Obsidian.
	['/a/g.matches("a")', 'unsure'],
	// Backtracking that could stall the server: not run.
	['/(a+)+$/.matches("aaa")', 'unsure'],
	['/a*b*c/.matches("abc")', 'unsure'],
	// No repeat, but too many ways to match the same text (2 to the 7th, 2 to the 7th): exponential all the same.
	['/(a|.)(a|.)(a|.)(a|.)(a|.)(a|.)(a|.)x/.matches("aaaaaaaaaaaaaaaaaaaa")', 'unsure'],
	['/a?a?a?a?a?a?a?aaaaaaa/.matches("aaaaaaa")', 'unsure'],
	// 2 to the 6th: few enough to run.
	['/a?a?a?a?a?a?aaaaaa/.matches("aaaaaa")', 'Boolean:true'],
	['/^\\d{4}-\\d{2}$/.matches("2026-12")', 'Boolean:true'],
	['/(?=a)a/.matches("a")', 'unsure'],
	['/(?=a:)a:/.matches("a:")', 'unsure'],
	// A repeated group whose inside can match one text two ways: exponential in the text's length.
	['/(a|aa)+b/.matches("aaaa")', 'unsure'],
	// An escaped bracket opens no class: the repeated group after it is still seen.
	['/\\[(a|aa)+\\]/.matches("[aaaa]")', 'unsure'],
	// A repeat bound written long is still a repeat: this one and `a*` make two without a small bound.
	['/a{0,1000000000000000000000}a*b/.matches("aaa")', 'unsure'],
	// A back-reference or lookaround: their cost the shape can't bound.
	['/(a)\\1/.matches("aa")', 'unsure'],
	['/(?<n>a)\\k<n>/.matches("aa")', 'unsure'],
	['/(?!a:)b/.matches("b")', 'unsure'],
	['/(?<=a>)b/.matches("a>b")', 'unsure'],
	['/(?<!a>)b/.matches("b")', 'unsure'],
	// With `v`, a class may hold strings (here `a` or `aa`): not one character, so never run.
	['/[\\q{a|aa}]+$/v.matches("aaa")', 'unsure'],
	['/\\p{RGI_Emoji}+$/v.matches("x")', 'unsure'],
	['/[a]+$/u.matches("aaa")', 'Boolean:true'],
	['/a/.matches("b".repeat(1000))', 'Boolean:false'],
	['/a/.matches("b".repeat(1001))', 'unsure'],
	// A `y` expression without `g` starts where it last stopped, file after file in Obsidian.
	['"aa".replace(/a/y, "b")', 'unsure'],
	['"aa".replace(/a/gy, "b")', 'String:bb'],

	// ── Dates and durations ──
	['note.Start.format("YYYY-MM-DD HH:mm")', 'String:2026-12-09 18:30'],
	['note.Start.format("[Day] D, h:mm")', 'String:Day 9, 6:30'],
	['note.Start.format("dddd")', 'unsure'],
	['note.Start.date()', 'Date:2026-12-09'],
	['note.Start.time()', 'String:18:30:00'],
	['note.Start.relative() > today()', 'Boolean:true'],
	['note.Start.relative().toString()', 'unsure'],
	['note.Start.year', 'Number:2026'],
	['note.Start.month', 'Number:12'],
	['note.Start.day', 'Number:9'],
	['note.Start.hour', 'Number:18'],
	['note.Start.minute', 'Number:30'],
	['note.Start.timestamp', `Number:${Date.UTC(2026, 11, 9, 17, 30)}`],
	['note.Start.isEmpty()', 'Boolean:false'],
	['(note.Day - today()).days', 'Number:15'],
	['today() + "1M"', 'Date:2027-01-09'],
	// JavaScript's month overflow: 31 February is 3 March.
	['date("2026-01-31") + "1M"', 'Date:2026-03-03'],
	['date("2024-02-29") + "1y"', 'Date:2025-03-01'],
	['today() + "2h"', 'Date:2026-12-09T02:00:00'],
	['today() - "1w"', 'Date:2026-12-02'],
	['today() + "x"', 'String:2026-12-09x'],
	['today() - "x"', 'throws'],
	['today() * 2', 'throws'],
	['note.Start == "2026-12-09"', 'Boolean:true'],
	['note.Start == date("2026-12-09T18:30")', 'Boolean:true'],
	['note.Start != date("2026-12-09T18:31")', 'Boolean:true'],
	['note.Day > "2026-12-01"', 'Boolean:true'],
	// Text on the left isn't read as a date: text against an instant is NaN.
	['"2026-12-01" < note.Day', 'Boolean:false'],
	['duration("1d") == "24h"', 'Boolean:true'],
	['duration("2h") * 2 == "4h"', 'Boolean:true'],
	['duration("1d") + duration("12h") > "1d"', 'Boolean:true'],
	['duration("1d").toString()', 'unsure'],
	['duration("1d").isEmpty()', 'unsure'],
	['note.Born.isType("date")', 'Boolean:true'],

	// ── Files ──
	['file.name', 'String:Dinner'],
	['file.basename', 'String:Dinner'],
	['file.fullname', 'String:Dinner.md'],
	['file.path', 'String:Calendar/Dinner.md'],
	['file.folder', 'String:Calendar'],
	['file.ext', 'String:md'],
	['file.size', 'Number:120'],
	['file.mtime', `Date:${local(Date.UTC(2026, 11, 1, 9, 15))}`],
	['file.ctime', 'unsure'],
	['file.backlinks', 'unsure'],
	['file.properties.Count', 'Number:3'],
	['file.FILE.NAME', 'String:Dinner'],
	['file.foo', 'throws'],
	['file.tags.contains("food")', 'Boolean:true'],
	['file.tags.length', 'unsure'],
	['file.hasTag("Food")', 'Boolean:true'],
	['file.hasTag("foo")', 'Boolean:false'],
	['file.hasTag("x", "#family")', 'Boolean:true'],
	['file.inFolder("Calendar")', 'Boolean:true'],
	['file.inFolder("calendar")', 'Boolean:false'],
	['file.hasProperty("Count")', 'Boolean:true'],
	['file.hasProperty("count")', 'Boolean:false'],
	['file.asLink()', 'Link:[[Calendar/Dinner.md]]'],
	['file.asLink("Here")', 'Link:[[Calendar/Dinner.md|Here]]'],
	['file.hasLink("Malte Arthur Refslund")', 'Boolean:true'],
	['file.hasLink(link("Malte Arthur Refslund"))', 'Boolean:true'],
	['file.hasLink(file("Barbara"))', 'Boolean:false'],
	// Unresolved: the server's link text lost any `#heading`, so it can't tell `Notes/Recipe` from `Notes/Recipe#x`.
	['file.hasLink("Notes/Recipe")', 'unsure'],
	['file.hasLink("Nowhere")', 'Boolean:false'],
	['file.links.contains(link("Malte Arthur Refslund"))', 'Boolean:true'],
	['file.links.length', 'unsure'],
	['file.links[0]', 'unsure'],
	['file.links.toString()', 'unsure'],
	['file.links.map(value)', 'unsure'],
	['file.links.isEmpty()', 'Boolean:false'],

	// ── Links ──
	['note.For.asFile().path', 'String:Info/People/Malte Arthur Refslund.md'],
	['note.For.asFile().properties.Born.year', 'Number:1990'],
	['note.For.linksTo(file("Malte Arthur Refslund"))', 'Boolean:true'],
	['note.For == "[[Malte Arthur Refslund]]"', 'Boolean:true'],
	['note.For == file("Malte Arthur Refslund")', 'Boolean:true'],
	// Text against a link compares with the link's text, from the text's side.
	['note.For == "Malte Arthur Refslund"', 'Boolean:true'],
	['note.For == "Malte"', 'Boolean:false'],
	['note.For.startsWith("Malte")', 'Boolean:true'],
	['link("Malte Arthur Refslund#Birthday") == note.For', 'Boolean:true'],
	['link("Barbara") == note.For', 'Boolean:false'],
	// Neither resolves: the texts as written decide, display text never counts.
	['link("Ghost", "A") == link("Ghost", "B")', 'Boolean:true'],
	['link("Ghost") == link("ghost")', 'Boolean:false'],
	['note.For.asFile() == file', 'Boolean:false'],
	['note.Secret.asFile()', 'Null:null'],

	// ── Tags ──
	['note.tags.contains("food")', 'Boolean:true'],
	['note.tags.contains("foo")', 'Boolean:false'],
	['note.tags[0].matches("FAMILY")', 'Boolean:true'],
	['note.tags.toString()', 'String:#family, #food/dinner'],

	// ── `this` (the base) ──
	['this.file.name', 'String:Family.base'],
	['this.file.ext', 'String:base'],
	['file.inFolder(this.file.folder)', 'Boolean:false'],
	['this.Count', 'Null:null'],
	['this.isType("ThisFile")', 'Boolean:true'],
	['this.isType("file")', 'Boolean:true'],
	['this == file', 'Boolean:false'],
	['this.formula.age', 'Null:null'],

	// ── Formulas ──
	['formula.age', 'Number:66'],
	['formula.label', 'String:Dinner with Mum (66)'],
	['formula.Age', 'Number:66'],
	['formula.shout', 'String:dinner with mum (66)'],
	['formula["age"]', 'Number:66'],
	['formula.loopA', 'throws'],
	['formula.bad', 'throws'],
	['formula.usesBad', 'throws'],
	['formula.blank', 'Null:null'],
	['formula.unreadable', 'unsure'],
	['formula.missing', 'throws']
];

describe('Bases expressions as Obsidian 1.15.1 evaluates them', () => {
	for (const [source, expected] of ROWS) test(`${source} → ${expected}`, () => expect(value(source)).toBe(expected));
});

describe('what the server needs to know, and is unsure without', () => {
	test('formulas and this without the base', () => {
		expect(value('formula.age', { formulas: null })).toBe('unsure');
		expect(value('this.file.name', { thisFile: null })).toBe('unsure');
	});
	test("a base with a formula that isn't text, which Obsidian refuses whole", () => {
		expect(value('formula.age', { formulas: { ...FORMULAS, odd: 5 } })).toBe('unsure');
	});
	test('links without the vault', () => {
		expect(value('note.For == link("Malte Arthur Refslund")', { vault: null })).toBe('unsure');
		expect(value('file("Barbara")', { vault: null })).toBe('unsure');
		// Text questions about a link need no vault.
		expect(value('note.For.startsWith("Malte")', { vault: null })).toBe('Boolean:true');
	});
	test("a note whose properties the server couldn't read, reached by a link", () => {
		const unread = file('Info/People/Malte Arthur Refslund.md', {}, { unread: true });
		expect(value('note.For.asFile().properties', { vault: vaultOf([DINNER, unread]) })).toBe('unsure');
		expect(value('note.For.asFile().name', { vault: vaultOf([DINNER, unread]) })).toBe('String:Malte Arthur Refslund');
	});
	test('a date-time with a zone the browser may read differently, or a date out of range', () => {
		expect(value('date("2026-12-09T10:00+0100")')).toBe('unsure');
		expect(value('date("2026-02-30")')).toBe('unsure');
		expect(value('date("2026-12-09T10:00:00.12345")')).toBe('unsure');
		expect(value('date("2026-12-09T10:00:00.5Z").timestamp')).toBe(`Number:${Date.UTC(2026, 11, 9, 10, 0, 0, 500)}`);
	});
});

describe('daylight saving, in the reader\'s zone', () => {
	// Saturday 28 March 2026, 13:00 in Copenhagen; the clocks go forward that night.
	const spring = { now: Date.UTC(2026, 2, 28, 12), offsetAt: copenhagen };
	test('a day across the change keeps the time of day, and is 23 hours long', () => {
		expect(value('now() + "1d"', spring)).toBe('Date:2026-03-29T13:00:00');
		expect(value('duration("1d").hours', spring)).toBe('Number:23');
		expect(value('duration("1d").days', spring)).toBe('Number:1');
		// 23 hours long as a difference, but a duration's fields count it from now through the local clock
		// (JavaScript's setMilliseconds), so across tonight's change those 23 hours come to 22.
		expect(value('(date("2026-03-30") - date("2026-03-29")).hours', spring)).toBe('Number:22');
		expect(value('date("2026-03-30") - date("2026-03-29") == duration("23h")', spring)).toBe('Boolean:true');
	});
	test('a time in the skipped hour moves on by that hour, as JavaScript moves it', () => {
		expect(value('date("2026-03-29T02:30").hour', spring)).toBe('Number:3');
		expect(value('date("2026-03-29T02:30").toString()', spring)).toBe('String:2026-03-29T03:30:00');
	});
	test('a summer date-time with a zone is read through the summer offset', () => {
		expect(value('date("2026-07-01T10:00Z").hour', spring)).toBe('Number:12');
	});
});

describe('the filter that started this: For != link("Malte Arthur Refslund", "Arthur")', () => {
	const leaf = 'For != link("Malte Arthur Refslund", "Arthur")';
	const ast = parseFilter({ and: [leaf] }, 'subscription', { lenient: true });
	if (!ast.ok) throw new Error(ast.error.error);
	const event = (For: unknown) => note('Calendar/Event.md', { properties: For === undefined ? {} : { For } });
	const shown = (For: unknown, vault = VAULT) => matchesLenient(ast.value, event(For), { now: NOW, zoneOffset: 60, vault });

	test('For as a link to Malte: the same file, so the event is left out', () => {
		expect(shown('[[Malte Arthur Refslund|Arthur]]')).toEqual({ value: false, thrown: [] });
		expect(shown('[[Info/People/Malte Arthur Refslund]]')).toEqual({ value: false, thrown: [] });
	});
	test('For as a one-item list of that link: Obsidian compares the item, so it is left out too', () => {
		expect(shown(['[[Malte Arthur Refslund]]'])).toEqual({ value: false, thrown: [] });
	});
	test('For as a two-item list: never equal to one link, so the event is shown', () => {
		expect(shown(['[[Malte Arthur Refslund]]', '[[Barbara]]'])).toEqual({ value: true, thrown: [] });
	});
	test('For naming someone else, or no For at all: shown', () => {
		expect(shown('[[Barbara]]')).toEqual({ value: true, thrown: [] });
		expect(shown(undefined)).toEqual({ value: true, thrown: [] });
	});
	test('Malte deleted: both links lead nowhere, and their texts are alike, so it is left out', () => {
		expect(shown('[[Malte Arthur Refslund]]', vaultOf([BARBARA]))).toEqual({ value: false, thrown: [] });
	});
	test('a list holding [[x]] without quotes is in doubt as a whole: joined, copied or compared raw too', () => {
		const props = { For: ['[[Malte Arthur Refslund]]'], Also: ['[[Malte Arthur Refslund]]'], Title: 'Tea' };
		const text = '---\nFor:\n  - [[Malte Arthur Refslund]]\nAlso: ["[[Malte Arthur Refslund]]"]\nTitle: Tea\n---\n';
		const at = file('Calendar/Event.md', { properties: props }, { text: () => text });
		const sources = [
			'note.For.join(",") != "[[Malte Arthur Refslund]]"',
			'note.For.toString() != "[[Malte Arthur Refslund]]"',
			'note.For.flat().contains("Malte Arthur Refslund")',
			'note.For.slice(0)[0] != "[[Malte Arthur Refslund]]"',
			'note.For != note.Also',
			'note.toString().length > 0',
			// `values()` gives the values raw, as Obsidian's does: checked all the same.
			'note.values().join(",") != "[[Malte Arthur Refslund]]"',
			'file.properties.values()[0] != "[[Malte Arthur Refslund]]"'
		];
		for (const source of sources) expect({ source, got: value(source, { at }) }).toEqual({ source, got: 'unsure' });
		// Inside a map in a list too, which a copy (`slice`) would otherwise type plainly.
		const inMap = file('Calendar/Event.md', { properties: { For: [{ who: '[[Barbara]]' }] } }, { text: () => '---\nFor:\n  - who: [[Barbara]]\n---\n' });
		expect(value('note.For.slice(0)[0].toString()', { at: inMap })).toBe('unsure');
		// A property without `[[` in it is answered, and every value of a note whose `[[` are in quotes.
		expect(value('note.Title', { at })).toBe('String:Tea');
		expect(value('note.values().length', { at: DINNER })).toBe('Number:18');
		const ctx = { now: NOW, zoneOffset: 60, vault: VAULT, formulas: { joined: 'note.For.join(", ")' }, this: FAMILY_BASE };
		expect(formulaValues(['joined'], at, ctx)).toEqual({ values: { joined: null }, unsure: ['joined'] });
		// Quoted, but in a frontmatter the two find apart (`...` closes it for the server only): unsure as well.
		const apart = file('Calendar/Event.md', { properties: { For: ['[[Malte Arthur Refslund]]'] } }, { text: () => '---\nFor: ["[[Malte Arthur Refslund]]"]\n...\n' });
		expect(value('note.For.length != 1', { at: apart })).toBe('unsure');
		// Two BOMs: the server's parser skips both, Obsidian one, and then finds no frontmatter.
		const boms = file('Calendar/Event.md', { properties: { For: '[[Malte Arthur Refslund]]' } }, { text: () => '\uFEFF\uFEFF---\nFor: "[[Malte Arthur Refslund]]"\n---\n' });
		expect(value('note.For', { at: boms })).toBe('unsure');
	});
	test("For written without quotes: a list in a list to YAML, a link to the server's parser, so unsure", () => {
		// The facts as the server's parser reads each text (packages/metadata keeps an unquoted `[[x]]` as text).
		const written = (fm: string, For: unknown) => file('Calendar/Event.md', { properties: { For } }, { text: () => `---\n${fm}\n---\n` });
		const run = (at: FilterFile) => matchesLenient(ast.value, at, { now: NOW, zoneOffset: 60, vault: VAULT });
		expect(run(written('For: [[Malte Arthur Refslund]]', '[[Malte Arthur Refslund]]'))).toEqual({ value: true, thrown: [leaf] });
		expect(run(written('For:\n  - [[Malte Arthur Refslund]]', ['[[Malte Arthur Refslund]]']))).toEqual({ value: true, thrown: [leaf] });
		expect(run(written('For: [ [[Barbara]] ]', ['[[Barbara]]']))).toEqual({ value: true, thrown: [leaf] });
		// In quotes, single or double, it is text to both, and answered.
		expect(run(written("For: '[[Malte Arthur Refslund]]'", '[[Malte Arthur Refslund]]'))).toEqual({ value: false, thrown: [] });
		expect(run(written('For: ["[[Barbara]]"]', ['[[Barbara]]']))).toEqual({ value: true, thrown: [] });
		// Only a link is in doubt: another property beside an unquoted one is answered.
		const beside = file('Calendar/Event.md', { properties: { For: 'Mum', Also: '[[Barbara]]' } }, { text: () => '---\nFor: Mum\nAlso: [[Barbara]]\n---\n' });
		expect(run(beside)).toEqual({ value: true, thrown: [] });
	});
});

describe('a link resolves only to files the reader may see', () => {
	// A closer file of the same name that the reader may not see: Obsidian's nearest-first rule would pick it.
	const HIDDEN_TWIN = file('Calendar/Malte Arthur Refslund.md', { properties: { Born: '1900-01-01' } });
	const SECRET = file('Private/Secret Plan.md', { properties: { Budget: 1000 } });
	const everything = [DINNER, MALTE, BARBARA, FAMILY_BASE, HIDDEN_TWIN, SECRET];
	const asReader = vaultOf(everything, [HIDDEN_TWIN.path, SECRET.path]);
	const withoutThem = vaultOf([DINNER, MALTE, BARBARA, FAMILY_BASE]);

	test('outside the linking note\'s folder the shortest path wins; a tie is unsure, as only the device knows its order', () => {
		const twins = (...paths: string[]) => vaultOf([DINNER, ...paths.map((p) => file(p))]);
		expect(value('link("Twin").asFile().path', { vault: twins('Long/Twin.md', 'A/Twin.md') })).toBe('String:A/Twin.md');
		expect(value('link("Twin").asFile().path', { vault: twins('A/Twin.md', 'B/Twin.md') })).toBe('unsure');
		// From the linking note's own folder, that one wins over a shorter path elsewhere.
		expect(value('link("[[Twin]]").asFile().path', { vault: twins('A/Twin.md', 'Calendar/Deep/Twin.md') })).toBe('String:A/Twin.md');
		expect(value('note.Twin.asFile().path', { at: note('Calendar/Dinner.md', { properties: { Twin: '[[Twin]]' } }), vault: twins('A/Twin.md', 'Calendar/Deep/Twin.md') })).toBe('String:Calendar/Deep/Twin.md');
	});
	test('the nearest file it may see wins, not a hidden nearer one', () => {
		expect(value('note.For.asFile().path', { vault: vaultOf(everything) })).toBe('String:Calendar/Malte Arthur Refslund.md');
		expect(value('note.For.asFile().path', { vault: asReader })).toBe('String:Info/People/Malte Arthur Refslund.md');
	});
	test('every probe answers exactly as if the hidden files did not exist', () => {
		const probes = [
			'file("Secret Plan")',
			'file("Private/Secret Plan")',
			'link("Secret Plan").asFile()',
			'note.Secret.asFile()',
			'note.Secret == link("Secret Plan")',
			'note.Secret == file("Secret Plan")',
			'link("Secret Plan").linksTo(file)',
			'file.hasLink("Secret Plan")',
			'file.hasLink("Private/Secret Plan")',
			'file.links.contains(link("Secret Plan"))',
			'note.For.asFile().properties.Born.year',
			'file("Malte Arthur Refslund").path',
			'link("Calendar/Malte Arthur Refslund").asFile()'
		];
		for (const probe of probes) expect({ probe, got: value(probe, { vault: asReader }) }).toEqual({ probe, got: value(probe, { vault: withoutThem }) });
	});
});

describe('how a lenient filter counts a leaf Obsidian throws on', () => {
	const at = DINNER;
	const ctx = { now: NOW, zoneOffset: 60, vault: VAULT, formulas: FORMULAS, this: FAMILY_BASE };
	const match = (source: unknown) => {
		const ast = parseFilter(source, 'subscription', { lenient: true });
		if (!ast.ok) throw new Error(ast.error.error);
		return matchesLenient(ast.value, at, ctx);
	};
	test('a formula loop leaves the file out, under not too, and is not reported as skipped', () => {
		expect(match({ and: ['formula.loopA'] })).toEqual({ value: false, thrown: [] });
		expect(match({ not: ['formula.loopA'] })).toEqual({ value: false, thrown: [] });
	});
	test('or and and stop early, as Obsidian does, so a later throw may never be reached', () => {
		expect(match({ or: ['file.inFolder("Calendar")', 'formula.loopA'] })).toEqual({ value: true, thrown: [] });
		expect(match({ or: ['formula.loopA', 'file.inFolder("Calendar")'] })).toEqual({ value: false, thrown: [] });
		expect(match({ and: ['file.inFolder("Nowhere")', 'formula.loopA'] })).toEqual({ value: false, thrown: [] });
		expect(match('file.inFolder("Calendar") || formula.loopA')).toEqual({ value: true, thrown: [] });
	});
	test('an unsure leaf before a throwing one keeps the file, since Obsidian might stop before the throw', () => {
		expect(match({ or: ['note.Title.upper()', 'formula.loopA'] })).toEqual({ value: true, thrown: ['note.Title.upper()'] });
		expect(match({ and: ['note.Title.upper()', 'formula.loopA'] })).toEqual({ value: false, thrown: ['note.Title.upper()'] });
	});
	test('formulas and this, from the base the view belongs to', () => {
		expect(match('formula.age > 60')).toEqual({ value: true, thrown: [] });
		expect(match('this.file.name == "Family.base"')).toEqual({ value: true, thrown: [] });
	});
});

describe("a note's links, answered only where both parsers read them alike", () => {
	const at = (text: string | undefined, over: Partial<FileFacts> = {}) => file('Calendar/Plan.md', over, text === undefined ? {} : { text: () => text });
	const links = (text: string | undefined, over: Partial<FileFacts> = {}) => ({
		empty: value('file.links.isEmpty()', { at: at(text, over) }),
		barbara: value('file.hasLink("Barbara")', { at: at(text, over) })
	});
	test('a note whose text holds nothing they read differently is answered', () => {
		expect(links('See [[Barbara]].', { links: ['Barbara'] })).toEqual({ empty: 'Boolean:false', barbara: 'Boolean:true' });
		expect(links('No links.')).toEqual({ empty: 'Boolean:true', barbara: 'Boolean:false' });
	});
	test('without its text, a note\'s links are unsure', () => {
		expect(links(undefined, { links: ['Barbara'] })).toEqual({ empty: 'unsure', barbara: 'unsure' });
	});
	test('a link to its own heading or block: Obsidian keeps it, the server drops it', () => {
		expect(links('Jump to [[#Plan]].').empty).toBe('unsure');
		expect(links('[[|x]]').empty).toBe('unsure');
		expect(links('[[ ]]').empty).toBe('unsure');
		expect(links('[top](#plan)').empty).toBe('unsure');
		expect(value('file.embeds.isEmpty()', { at: at('![[#Plan]]') })).toBe('unsure');
	});
	test('an obsidian: address, which the server reads as a link to its file', () => {
		expect(links('[r](obsidian://open?file=Barbara)', { links: ['Barbara'] }).barbara).toBe('unsure');
	});
	test('a note full of links is looked through once, not again from each one', () => {
		// Each looked through again from every `[[` or `](` would take some 10 to the 9th steps or more.
		expect(links('[['.repeat(100000)).empty).toBe('Boolean:true');
		expect(links('[[\n'.repeat(50000) + ']]').empty).toBe('Boolean:true');
		expect(links('[[a]] '.repeat(50000), { links: ['a'] }).empty).toBe('Boolean:false');
		expect(links('[w](https://example.org) '.repeat(50000)).empty).toBe('Boolean:true');
	});
	test('a target or address either reads differently, or drops and the other keeps', () => {
		// The server takes `Re:` for an address and drops the link; Obsidian keeps it.
		expect(links('Follow-up from [[Re: Budget]].').empty).toBe('unsure');
		// Spaces before it, too: the server's parser skips them before it looks for a scheme.
		expect(links('Follow-up from [[ Re: Budget]].').empty).toBe('unsure');
		expect(links('![[ab:c.png]]').empty).toBe('unsure');
		expect(links('[[TODO: plan|the plan]]').empty).toBe('unsure');
		// A time in a name is no scheme: both keep it.
		expect(links('[[Meeting 10:30]]', { links: ['Meeting 10:30'] }).empty).toBe('Boolean:false');
		// Obsidian drops a backslash before a `|`, turns a no-break space into a space and normalizes letters.
		expect(links('[[Barbara\\|B]]', { links: ['Barbara\\'] }).barbara).toBe('unsure');
		expect(links('[[Bar\u00A0bara]]').empty).toBe('unsure');
		expect(links('[[Cafe\u0301]]').empty).toBe('unsure');
		expect(links('[[a [[b]]').empty).toBe('unsure');
		expect(links('[[' + 'x'.repeat(4001) + ']]').empty).toBe('unsure');
		// Any markdown link but one to an address with a scheme (both drop those), and a reference definition.
		expect(links('[a](Info/People/Barbara.md)', { links: ['Info/People/Barbara.md'] }).barbara).toBe('unsure');
		expect(links('[a](b(c)%zz)').empty).toBe('unsure');
		expect(links('[a](mailto:x@example.org) and [b](<https://example.org/a b>)').empty).toBe('Boolean:true');
		expect(links('See [a][ref].\n\n[ref]: Info/People/Barbara.md').empty).toBe('unsure');
		expect(links('A note.[^1]\n\n[^1]: A footnote.').empty).toBe('Boolean:true');
	});
	test("a note's text is read once, however many questions ask about its links and link properties", () => {
		let reads = 0;
		const text = '---\nWho: "[[Barbara]]"\n---\nSee [[Barbara]] ![[cat.png]]';
		const plan = file('Calendar/Plan.md', { properties: { Who: '[[Barbara]]' }, links: ['Barbara'], embeds: ['cat.png'] }, { text: () => (reads++, text) });
		const source = 'note.Who == link("Barbara") && file.hasLink("Barbara") && file.links.contains(link("Barbara")) && !file.embeds.isEmpty()';
		expect(value(source, { at: plan })).toBe('Boolean:true');
		expect(reads).toBe(1);
	});
	test("one FilterFile's text is loaded once however many evaluations read it, as in a server's batch", () => {
		let reads = 0;
		const text = '---\nWho: "[[Barbara]]"\n---\nSee [[Barbara]].';
		const plan = file('Calendar/Plan.md', { properties: { Who: '[[Barbara]]' }, links: ['Barbara'] }, { text: () => (reads++, text) });
		const ast = parseFilter({ and: ['note.Who == link("Barbara")', 'file.hasLink("Barbara")'] }, 'subscription', { lenient: true });
		if (!ast.ok) throw new Error(ast.error.error);
		const ctx = { now: NOW, zoneOffset: 60, vault: VAULT };
		expect(matchesLenient(ast.value, plan, ctx)).toEqual({ value: true, thrown: [] });
		// The second loads nothing, so it does far less work than one load costs.
		expect(matchesLenient(ast.value, plan, { ...ctx, work: new WorkBudget(1000) })).toEqual({ value: true, thrown: [] });
		expect(reads).toBe(1);
	});
	test('a `[[` in the frontmatter not just after a quote: YAML reads a list in a list there, so unsure', () => {
		const who = { properties: { Who: '[[Barbara]]' }, links: ['Barbara'] };
		expect(links('---\nWho: "[[Barbara]]"\n---\n', who).barbara).toBe('Boolean:true');
		expect(links('---\nWho: [[Barbara]]\n---\n', who).barbara).toBe('unsure');
		expect(links('---\nWho:\n- [[Barbara]]\n---\n', who).barbara).toBe('unsure');
		// After the closing line it is the body's: an ordinary link. An empty frontmatter closes at once.
		expect(links('---\nWho: "[[Barbara]]"\n---\nSee [[Barbara]].', who).barbara).toBe('Boolean:true');
		expect(links('---\n---\nSee [[Barbara]].', { links: ['Barbara'] }).barbara).toBe('Boolean:true');
		expect(links('---\r\nWho: "[[Barbara]]"\r\n---\r\nSee [[Barbara]].', who).barbara).toBe('Boolean:true');
		// Both skip a BOM, and take a lone `\r` for a line break (and a lone `\r` is refused in the body anyway).
		expect(links('\uFEFF---\nWho: [[Barbara]]\n---\n', who).barbara).toBe('unsure');
		expect(links('\uFEFF---\nWho: "[[Barbara]]"\n---\n', who).barbara).toBe('Boolean:true');
		expect(links('---\rWho: [[Barbara]]\r---\r', who).barbara).toBe('unsure');
		expect(links('See\r[[Barbara]].', { links: ['Barbara'] }).barbara).toBe('unsure');
		const lone = file('Calendar/Plan.md', who, { text: () => '---\rWho: "[[Barbara]]"\r---\r' });
		expect(value('note.Who == link("Barbara")', { at: lone })).toBe('Boolean:true');
		const loneUnquoted = file('Calendar/Plan.md', who, { text: () => '---\rWho: [[Barbara]]\r---\r' });
		expect(value('note.Who == link("Barbara")', { at: loneUnquoted })).toBe('unsure');
		// Spaces after the closing dashes close it for both.
		expect(links('---\nA: 1\n--- \nSee [[Barbara]].', { links: ['Barbara'] }).barbara).toBe('Boolean:true');
		// Where they close it apart, or only one opens one, or it never closes: unsure.
		expect(links('---\nA: 1\n----\nSee [[Barbara]].', { links: ['Barbara'] }).barbara).toBe('unsure');
		expect(links('---\nA: 1\n...\nSee [[Barbara]].', { links: ['Barbara'] }).barbara).toBe('unsure');
		expect(links('--- \nWho: "[[Barbara]]"\n---\n', who).barbara).toBe('unsure');
		expect(links('---\nWho: "[[Barbara]]"\n', who).barbara).toBe('unsure');
		// No frontmatter: a `---` line further down is no opening.
		expect(links('See [[Barbara]].\n---\n', { links: ['Barbara'] }).barbara).toBe('Boolean:true');
	});
	test('tags written as `[[…]]`: the server keeps a tag, YAML without quotes reads a list in a list', () => {
		const tagged = (text: string, tags: unknown) => file('Calendar/Plan.md', { properties: { tags }, tags: ['[[x]]'] }, { text: () => text });
		expect(value('note.tags.isEmpty()', { at: tagged('---\ntags: [[x]]\n---\n', '[[x]]') })).toBe('unsure');
		expect(value('note.tags.isEmpty()', { at: tagged('---\ntags:\n  - [[x]]\n---\n', ['[[x]]']) })).toBe('unsure');
		expect(value('note.tags.isEmpty()', { at: tagged('---\ntags: "[[x]]"\n---\n', '[[x]]') })).toBe('Boolean:false');
		expect(value('file.hasTag("x")', { at: tagged('---\ntags: [[x]]\n---\n', '[[x]]') })).toBe('unsure');
	});
	test('a markdown destination the two decode differently', () => {
		expect(links('[r](Info/People/Barbara%2Emd)', { links: ['Info/People/Barbara.md'] }).barbara).toBe('unsure');
		expect(links('[r](<Info/People/Barbara.md>)', { links: ['Info/People/Barbara.md'] }).barbara).toBe('unsure');
	});
	test('frontmatter: alike only for a value that is one whole link, outside any map', () => {
		const fm = (properties: Record<string, unknown>, links: string[]) => value('file.hasLink("Barbara")', { at: at('', { properties, links }) });
		expect(fm({ Who: '[[Barbara]]' }, ['Barbara'])).toBe('Boolean:true');
		expect(fm({ Who: ['[[Barbara]]', 'x'] }, ['Barbara'])).toBe('Boolean:true');
		// Obsidian reads no link out of text around one; the server does.
		expect(fm({ Who: 'with [[Barbara]]' }, ['Barbara'])).toBe('unsure');
		// Obsidian reads a link in a map; the server doesn't.
		expect(fm({ Meta: { who: '[[Barbara]]' } }, [])).toBe('unsure');
		// Obsidian reads a markdown link; the server doesn't.
		expect(fm({ Who: '[Barbara](Info/People/Barbara.md)' }, [])).toBe('unsure');
		// The server drops a link to a "scheme" or to nothing; Obsidian keeps both.
		expect(fm({ Related: '[[Re: Budget]]' }, [])).toBe('unsure');
		expect(fm({ Related: '[[#Plan]]' }, [])).toBe('unsure');
		// Below 32 lists, the server reads no link.
		let deep: unknown = '[[Barbara]]';
		for (let i = 0; i < 33; i++) deep = [deep];
		expect(fm({ Deep: deep }, [])).toBe('unsure');
	});
	test('a file that is not a note has no links, with or without its text; a canvas is unsure', () => {
		expect(value('file.links.isEmpty()', { at: FAMILY_BASE })).toBe('Boolean:true');
		expect(value('file.links.isEmpty()', { at: file('Calendar/Board.canvas', {}, { text: () => '{}' }) })).toBe('unsure');
	});
});

describe('the work a filter may do: past its budget a leaf is unsure', () => {
	const ctx = { now: NOW, zoneOffset: 60, vault: VAULT, formulas: FORMULAS, this: FAMILY_BASE };
	const leaf = (source: string) => {
		const ast = parseFilter({ and: [source] }, 'subscription', { lenient: true });
		if (!ast.ok) throw new Error(ast.error.error);
		return ast.value;
	};
	const match = (source: string, extra: { work?: WorkBudget } = {}, at = DINNER) => matchesLenient(leaf(source), at, { ...ctx, ...extra });
	const unknown = (source: string) => expect(match(source)).toEqual({ value: true, thrown: [source] });
	const answered = (source: string) => expect(match(source)).toEqual({ value: true, thrown: [] });

	// Each pair: one within a file's budget (FILE_WORK), one past it only because of the kind of work named.
	test('every node evaluated, and every step of a loop', () => {
		answered('"a".repeat(3000).split("").reduce(acc + 1, 0) == 3000');
		unknown('"a".repeat(10000).split("").reduce(acc + 1, 0) > 0');
	});
	test('every text made', () => {
		answered('"a".repeat(150000).lower().lower().length > 0');
		unknown('"a".repeat(150000).lower().lower().lower().lower().length > 0');
	});
	test('every item looked through, and every comparison of a sort', () => {
		answered('"a".repeat(30).split("").containsAny("b".repeat(30).split("")) == false');
		unknown('"a".repeat(300).split("").containsAny("b".repeat(300).split(""))');
		answered('"1".repeat(4000).split("").map(number(value)).length > 0');
		unknown('"1".repeat(4000).split("").map(number(value)).sort().length > 0');
	});
	test('every item copied: by flat() and by + of two lists, as well as the list they make', () => {
		const big = { formulas: { ...FORMULAS, big: '"a".repeat(15000).split("")' } };
		const run = (source: string) => matchesLenient(leaf(source), DINNER, { ...ctx, ...big });
		expect(run('formula.big.length == 15000')).toEqual({ value: true, thrown: [] });
		expect(run('[formula.big, formula.big].flat().length > 0')).toEqual({ value: true, thrown: ['[formula.big, formula.big].flat().length > 0'] });
		expect(run('(formula.big + formula.big).length > 0')).toEqual({ value: true, thrown: ['(formula.big + formula.big).length > 0'] });
	});
	test('a regular expression costs its worst case, by the shape of its pattern', () => {
		// About 47 000 units each, so two are past a file's budget.
		answered('/a*b/.matches("a".repeat(1000)) == false');
		unknown('/a*b/.matches("a".repeat(1000)) || /a*c/.matches("a".repeat(1000))');
		// A bounded repeat lengthens each try: about 40 000 units each here, about 11 000 without its count.
		unknown('/x{20}a*b/.matches("a".repeat(300)) || /x{20}a*c/.matches("a".repeat(300))');
	});
	test("reading a note's text for its links costs what loading the note does", () => {
		const at = file('Calendar/Plan.md', {}, { text: () => '' });
		expect(match('file.links.isEmpty()', { work: new WorkBudget(4000) }, at)).toEqual({ value: true, thrown: ['file.links.isEmpty()'] });
		expect(match('file.links.isEmpty()', { work: new WorkBudget(6000) }, at)).toEqual({ value: true, thrown: [] });
	});
	test("a size that is no number can't give work back or switch the budget off", () => {
		unknown('"a".repeat(0 / 0).length == 0 && "a".repeat(10000).split("").reduce(acc + 1, 0) > 0');
	});
	test("an object's text is measured at its longest before it's built: six characters to one, JSON's escapes", () => {
		const props = (n: number) => file('Calendar/Big.md', { properties: { Big: 'x'.repeat(n) } });
		expect(value('file.properties.toString().length', { at: props(100000) })).toBe('Number:100010');
		expect(value('file.properties.toString().length', { at: props(200000) })).toBe('unsure');
	});
	test("a batch's matches share its budget: once it's spent, every file left is unsure", () => {
		const source = 'note.Title == "Dinner with Mum"';
		const work = new WorkBudget(100);
		expect(match(source, { work })).toEqual({ value: true, thrown: [] });
		expect(match(source, { work }, BARBARA)).toEqual({ value: false, thrown: [] });
		let spent = match(source, { work }, BARBARA);
		for (let i = 0; i < 100 && !spent.thrown.length; i++) spent = match(source, { work }, BARBARA);
		expect(spent).toEqual({ value: true, thrown: [source] });
		// A new batch starts afresh.
		expect(match(source, { work: new WorkBudget(100) }, BARBARA)).toEqual({ value: false, thrown: [] });
	});
});

describe("Obsidian's rewrite of a not of a lone not", () => {
	const ctx = { now: NOW, zoneOffset: 60 };
	test('of several parts is skipped (Obsidian may read it as `and`, not `or`); of one part it is that part', () => {
		const several = { not: [{ not: ['file.inFolder("Calendar")', 'file.inFolder("Nowhere")'] }] };
		const parsed = parseFilter(several, 'subscription', { lenient: true });
		if (!parsed.ok) throw new Error(parsed.error.error);
		expect(skippedLeaves(parsed.value)).toEqual([JSON.stringify(several)]);
		const one = parseFilter({ not: [{ not: ['file.inFolder("Nowhere")'] }] }, 'subscription', { lenient: true });
		if (!one.ok) throw new Error(one.error.error);
		expect(matchesLenient(one.value, DINNER, ctx)).toEqual({ value: false, thrown: [] });
	});
	test('after Obsidian tidies the groups: an `and` or `or` of one part is that part, empty groups go', () => {
		const skipped = (source: unknown) => {
			const parsed = parseFilter(source, 'subscription', { lenient: true });
			if (!parsed.ok) throw new Error(parsed.error.error);
			return skippedLeaves(parsed.value);
		};
		const several = { not: ['file.inFolder("Calendar")', 'file.inFolder("Nowhere")'] };
		const wrapped = { not: [{ and: [several] }] };
		expect(skipped(wrapped)).toEqual([JSON.stringify(wrapped)]);
		const besideEmpty = { not: [several, { or: [] }] };
		expect(skipped(besideEmpty)).toEqual([JSON.stringify(besideEmpty)]);
		// Not tidied into an `and`: a `not` of two parts, or of a `not` of one.
		expect(skipped({ not: [several, 'file.inFolder("A")'] })).toEqual([]);
		expect(skipped({ not: [{ and: [{ not: ['file.inFolder("A")'] }] }] })).toEqual([]);
	});
});

describe('every step of work is charged, by what it costs', () => {
	/** The work an expression is charged, with no budget to stop it; its value (or throw) doesn't matter here. */
	const unitsOf = (source: string, o: Options = {}) => {
		const expr = parseBases(source);
		const ev = new Evaluation({ now: NOW, offsetAt: () => 60, vault: o.vault === undefined ? VAULT : o.vault, formulas: FORMULAS, thisFile: FAMILY_BASE });
		const budget = new WorkBudget(1e12);
		metered(budget, () => {
			try {
				evaluateBases(expr, new Entry(o.at ?? DINNER, ev), ev);
			} catch (e) {
				// RECOVER: an unsure or throwing expression was still charged for what it did.
				if (!(e instanceof BasesError) && !(e instanceof FilterEvalError)) throw e;
			}
		});
		return 1e12 - budget.left;
	};
	const N = 20_000;
	/** A note with `n` properties, tags and unresolvable links (its text holding those links, plainly). */
	const many = (n: number) => {
		const names = Array.from({ length: n }, (_, i) => `k${i}`);
		return file(
			'Calendar/Many.md',
			{ properties: Object.fromEntries(names.map((k, i) => [k, i])), tags: names, links: names },
			{ text: () => names.map((k) => `[[${k}]]`).join(' ') }
		);
	};
	const at = { at: many(N) };
	// Each: the expression, one without the step it names, and the least that step must be charged.
	const rows: [step: string, source: string, without: string, least: number, o?: Options][] = [
		['containsAny, each text looked through', `"a".repeat(${N}).containsAny("b", "c", "d", "e", "f", "g", "h", "i")`, `"a".repeat(${N})`, (N * 8) / 256],
		['containsAll, each text looked through', `"a".repeat(${N}).containsAll("a", "c", "d", "e", "f", "g", "h", "i")`, `"a".repeat(${N})`, (N * 8) / 256],
		['split by text, the pieces made', `"a,".repeat(${N}).split(",")`, `"a,".repeat(${N})`, N + N / 16],
		['map, each step', `"a".repeat(${N}).split("").map(1)`, `"a".repeat(${N}).split("")`, 3.5 * N],
		['filter, each step', `"a".repeat(${N}).split("").filter(true)`, `"a".repeat(${N}).split("")`, 3.5 * N],
		["an object's map, each step", 'file.properties.map(1)', 'file.properties', 5.5 * N, at],
		["an object's keys", 'file.properties.keys()', 'file.properties', 1.8 * N, at],
		['a call, each argument', `max(${'1, '.repeat(2000)}1)`, '1', 2 * 2000, {}],
		['two lists compared', `"a".repeat(${N}).split("") == "a".repeat(${N}).split("")`, `"a".repeat(${N}).split("").length == "a".repeat(${N}).split("").length`, 0.9 * N],
		["a file's tags looked through", 'file.tags.contains("zzz")', 'file.tags', 0.9 * N, at],
		['title, each word', `"a ".repeat(${N}).title()`, `"a ".repeat(${N})`, N],
		['reverse, each character', `"a".repeat(${N}).reverse()`, `"a".repeat(${N})`, N],
		["a list's numbers", `"1".repeat(${N}).split("").map(number(value)).sum()`, `"1".repeat(${N}).split("").map(number(value))`, 0.9 * N],
		["a list's dates", `"2026-01-01,".repeat(${N}).split(",").earliest()`, `"2026-01-01,".repeat(${N}).split(",")`, 0.9 * N],
		['median, the sort', `"1".repeat(${N}).split("").map(number(value)).median()`, `"1".repeat(${N}).split("").map(number(value)).sum()`, 14 * N],
		['unique, each item and each one alike', `"a".repeat(${N}).split("").unique()`, `"a".repeat(${N}).split("")`, 1.9 * N],
		["hasLink, each of the file's links", 'file.hasLink("zzz")', 'file.links', 0.9 * N, at],
		['each link followed', 'file.hasLink("Barbara")', 'file.hasLink("zzz")', 4 * N, at],
		['hasTag, each tag', 'file.hasTag("zzz")', 'file.tags', 0.9 * N, at],
		['replace by text, its text read for the text replaced', `"a".repeat(${256 * 1000}).replace("b", "c")`, `"a".repeat(${256 * 1000})`, (256 * 1000) / 8 + 500],
		['escapeHTML, its text read', `escapeHTML("a".repeat(${256 * 1000}))`, `"a".repeat(${256 * 1000})`, (256 * 1000) / 8 + 500],
		['a regular expression, its pattern read', `/${'a'.repeat(25600)}/.matches("b")`, '1', 25600 / 32 + 50],
		// 64 ways at each of 1 001 places, each up to 19 steps: 1 001 × 64 × 19 / 64.
		['a regular expression, each way it can go', '/a?a?a?a?a?a?b/.matches("a".repeat(1000))', '/ab/.matches("a".repeat(1000))', 18000],
		['a text method, its text read', `"a".repeat(${256 * 1000}).startsWith("b")`, `"a".repeat(${256 * 1000})`, 1000],
		['replace by text, each piece between', `"a,".repeat(${N}).replace(",", ";")`, `"a,".repeat(${N})`, N],
		['join, each item', `"a".repeat(${N}).split("").join("")`, `"a".repeat(${N}).split("")`, N],
		[
			"a note's text read for its links: loading it, and each character",
			'file.links',
			'file.name',
			5000 + (256 * 1000) / 512,
			{ at: file('Calendar/Long.md', {}, { text: () => 'x'.repeat(256 * 1000) }) }
		]
	];
	for (const [step, source, without, least, o] of rows) {
		test(step, () => expect(unitsOf(source, o) - unitsOf(without, o)).toBeGreaterThanOrEqual(least));
	}
	test("a link property: the note's text loaded, and its frontmatter read for quotes", () => {
		const head = 'x'.repeat(256 * 1000);
		const at = { at: file('Calendar/Big.md', { properties: { Who: '[[Barbara]]', Other: 'x' } }, { text: () => `---\nWho: "[[Barbara]]"\nOther: ${head}\n---\n` }) };
		expect(unitsOf('note.Who', at) - unitsOf('note.Other', at)).toBeGreaterThanOrEqual(5000 + (256 * 1000) / 256);
	});
	test('a property looked through for a [[, every list and item in it', () => {
		const nested = Array.from({ length: 1000 }, () => Array.from({ length: 20 }, () => 'x'));
		const at = { at: file('Calendar/Big.md', { properties: { Nested: nested, Other: 'x' } }) };
		expect(unitsOf('note.Nested', at) - unitsOf('note.Other', at)).toBeGreaterThanOrEqual(1000 * 21);
	});
	test("a property's text read as a link, an address and a date before it's text", () => {
		const big = file('Calendar/Big.md', { properties: { Big: 'x'.repeat(256 * 1000) } });
		expect(unitsOf('note.Big', { at: big })).toBeGreaterThanOrEqual((256 * 1000) / 16 + 500);
	});
	test('a link looked up among several files of its name, each of them', () => {
		const twins = Array.from({ length: 2000 }, (_, i) => file(`F${i}/Twin.md`));
		const vault = vaultOf([DINNER, ...twins]);
		expect(unitsOf('link("F7/Twin").asFile()', { vault }) - unitsOf('link("F7/Twin")', { vault })).toBeGreaterThanOrEqual(2000);
	});
});

describe("a base's formulas as a subscription's properties: plain JSON, null where the server can't say", () => {
	const formulas = {
		...FORMULAS,
		when: 'note.Start',
		who: 'note.For',
		owners: 'note.Owners',
		meta: 'note.Meta',
		long: 'duration("1d")',
		links: 'file.links',
		nan: '0 / 0'
	};
	const ctx = { now: NOW, zoneOffset: 60, vault: VAULT, formulas, this: FAMILY_BASE };
	test('text, numbers, yes/no, lists, a date as its text, a link as its [[…]] text', () => {
		const got = formulaValues(['age', 'label', 'shout', 'blank', 'when', 'who', 'owners', 'nothing'], DINNER, ctx);
		expect(got).toEqual({
			values: {
				age: 66,
				label: 'Dinner with Mum (66)',
				shout: 'dinner with mum (66)',
				blank: null,
				when: '2026-12-09T18:30:00',
				who: '[[Malte Arthur Refslund|Arthur]]',
				owners: ['Arthur', 'Basia'],
				// No formula of that name in the base: nothing to work out.
				nothing: null
			},
			unsure: []
		});
	});
	test("null, and named, where Obsidian fails or the server can't give it as Obsidian would", () => {
		const got = formulaValues(['loopA', 'bad', 'unreadable', 'meta', 'long', 'links', 'nan', 'age'], DINNER, ctx);
		expect(got.unsure).toEqual(['loopA', 'bad', 'unreadable', 'meta', 'long', 'links', 'nan']);
		expect(Object.values(got.values)).toEqual([null, null, null, null, null, null, null, 66]);
	});
	test('without the base, every one is unsure', () => {
		expect(formulaValues(['age'], DINNER, { ...ctx, formulas: undefined })).toEqual({ values: { age: null }, unsure: ['age'] });
	});
	test("one file's values make at most PLAIN_MAX characters of JSON, escapes counted; past it, null and unsure", () => {
		const big = {
			...ctx,
			formulas: {
				...formulas,
				// 40 003 characters of JSON: each quote is written \", with two quotes around and a comma.
				quotes: `'"'.repeat(20000)`,
				text: '"a".repeat(30000)',
				// Items of 13 characters each: about 1 960 fit after the quotes, of 3 001.
				many: '"aaaaaaaaaa,".repeat(3000).split(",")',
				fits: `"a".repeat(${PLAIN_MAX - 3})`,
				over: `"a".repeat(${PLAIN_MAX - 2})`,
				// A list's brackets count too: one text in it makes 5 characters more than the text.
				listFits: `["a".repeat(${PLAIN_MAX - 5})]`,
				listOver: `["a".repeat(${PLAIN_MAX - 4})]`
			}
		};
		const got = formulaValues(['quotes', 'text', 'many', 'label'], DINNER, big);
		// The text doesn't fit after the quotes; the list fails partway, and gives back what it took.
		expect(got.unsure).toEqual(['text', 'many']);
		expect(got.values).toEqual({ quotes: '"'.repeat(20000), text: null, many: null, label: 'Dinner with Mum (66)' });
		expect(formulaValues(['fits'], DINNER, big).unsure).toEqual([]);
		expect(formulaValues(['over'], DINNER, big)).toEqual({ values: { over: null }, unsure: ['over'] });
		expect(formulaValues(['listFits'], DINNER, big).unsure).toEqual([]);
		expect(formulaValues(['listOver'], DINNER, big)).toEqual({ values: { listOver: null }, unsure: ['listOver'] });
	});
	test('a number, yes/no and null take the room JSON writes them in at their longest, with a comma', () => {
		// The text leaves exactly `left` characters for the value after it.
		const sized = (left: number, value: string) => ({ ...ctx, formulas: { ...formulas, text: `"a".repeat(${PLAIN_MAX - 3 - left})`, value } });
		for (const [value, size] of [['1', 26], ['true', 6], ['note.Missing', 5]] as const) {
			expect(formulaValues(['text', 'value'], DINNER, sized(size, value)).unsure).toEqual([]);
			expect(formulaValues(['text', 'value'], DINNER, sized(size - 1, value)).unsure).toEqual(['value']);
		}
	});
	test("a file's formulas share its work budget, and a batch's", () => {
		const slow = { ...ctx, formulas: { ...formulas, slow: '"a".repeat(10000).split("").reduce(acc + 1, 0)' } };
		expect(formulaValues(['slow', 'age'], DINNER, slow)).toEqual({ values: { slow: null, age: null }, unsure: ['slow', 'age'] });
		expect(formulaValues(['age'], DINNER, { ...ctx, work: new WorkBudget(0) })).toEqual({ values: { age: null }, unsure: ['age'] });
		expect(formulaValues(['age'], DINNER, { ...ctx, work: new WorkBudget(1000) })).toEqual({ values: { age: 66 }, unsure: [] });
	});
	test('a formula named __proto__ is a name like any other', () => {
		const odd = { ...ctx, formulas: { ...formulas, ...JSON.parse('{"__proto__": "1 + 1"}') } };
		const got = formulaValues(['__proto__'], DINNER, odd);
		expect(Object.keys(got.values)).toEqual(['__proto__']);
		expect(Object.getOwnPropertyDescriptor(got.values, '__proto__')?.value).toBe(2);
	});
	test('each value written is charged; a list whose order the server lacks is unsure for that reason', () => {
		const numbers = new ListValue(Array.from({ length: 20000 }, (_, i) => i));
		const budget = new WorkBudget(1e12);
		metered(budget, () => plain(numbers, { left: 1e9 }));
		expect(1e12 - budget.left).toBeGreaterThanOrEqual(20000);
		const long = new TextValue('a'.repeat(64000));
		const read = new WorkBudget(1e12);
		metered(read, () => plain(long, { left: 1e9 }));
		expect(1e12 - read.left).toBeGreaterThanOrEqual(64000 / 16);
		const tags = new ListValue(['a', 'b'], undefined, true);
		expect(() => plain(tags, { left: 1e9 })).toThrow("the order or length of a file's links or tags");
	});
});
