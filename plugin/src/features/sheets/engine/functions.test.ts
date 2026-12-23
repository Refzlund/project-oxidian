/*
	Formulas with the answers Google Sheets gives. Each row: formula, expected value, and the
	cells it reads (on "Sheet 1"). The formula runs in a scratch cell (ZZ1000).
*/

import { describe, expect, test } from 'bun:test'
import type { CellValue } from '../model'
import { dateValue } from '../../math/value'
import { calc, type CellInputs } from './workbook-fixture'

/** A date a date function answers (rule 20): matched by its serial. */
const day = (serial: number) => dateValue(serial, 'date')

/** An expected error, matched by code only. */
const error = (code: string) => ({ error: code })

/** One table row: formula, Sheets' answer, cells. */
type Case = [string, unknown, CellInputs?]

/** Checks a formula against Sheets' answer; fractions compare to 9 decimals. */
function expectSheets(formula: string, expected: unknown, cells: CellInputs = {}) {
	const actual = calc(formula, cells)
	if (typeof expected === 'number' && !Number.isInteger(expected)) expect(actual as number).toBeCloseTo(expected, 9)
	else if (expected !== null && typeof expected === 'object' && !Array.isArray(expected)) expect(actual).toMatchObject(expected as object)
	else expect(actual).toEqual(expected as CellValue)
}

/** A describe block running every row of a table. */
function table(name: string, cases: Case[]) {
	describe(name, () => {
		for (const [formula, expected, cells] of cases) test(`${formula} → ${JSON.stringify(expected)}`, () => expectSheets(formula, expected, cells))
	})
}

/** Criteria data: A1:A6 = 1, 5, 10, apple, Banana, (blank); B1:B6 = 10…60. */
const criteriaData: CellInputs = { A1: '1', A2: '5', A3: '10', A4: 'apple', A5: 'Banana', B1: '10', B2: '20', B3: '30', B4: '40', B5: '50', B6: '60' }

// Where Sheets contradicts maths, maths wins (Tasks/One maths language, rules 1 and 2): a sign binds looser
// than `^`, and powers in a row go right to left. Excel files translate (`sheets/excel-formula.ts`).
table('operators and precedence', [
	['=-2^2', -4],
	['=2^-1', 0.5],
	['=1+2&3', '33'],
	['=50%', 0.5],
	['=2^3^2', 512],
	['=2*3+4', 10],
	['=2*(3+4)', 14],
	['=10/4', 2.5],
	['=1/0', error('#DIV/0!')],
	['="3"+4', 7],
	// `+` joins text where Sheets gives an error (rule 6).
	['="a"+1', 'a1'],
	['=TRUE+1', 2],
	['=A1+1', 1],
	['=A1&"x"', 'x'],
	['="a"="A"', true],
	['=1<"a"', true],
	['="a"<TRUE', true],
	['=1="1"', false],
	['=0.1+0.2=0.3', true],
	['=3%*200', 6],
	['="x"&1.5', 'x1.5'],
	['=1/3&""', '0.333333333333333'],
	['=-"3"', -3],
	['=--TRUE', 1],
	['=1<2=TRUE', true],
	['=1+', error('#ERROR!')],
	['=#N/A+1/0', error('#N/A')],
	['=(1/0)+NA()', error('#DIV/0!')],
	['="1,000"+1', 1001],
	['="50%"*2', 1],
	['=A1:A3*2', [[2], [4], [6]], { A1: '1', A2: '2', A3: '3' }],
	['={1,2;3,4}', [[1, 2], [3, 4]]],
	['={1,2}+{10;20}', [[11, 12], [21, 22]]],
	['={A1:A2,B1:B2}', [[1, 3], [2, 4]], { A1: '1', A2: '2', B1: '3', B2: '4' }],
	['=SUM(1;2;3)', 6],
	['=SUM(B1:INDEX(B1:B3,2))', 3, { B1: '1', B2: '2', B3: '3' }],
	['=SUM(INDEX(B1:B3,2):B3)', 5, { B1: '1', B2: '2', B3: '3' }],
	['=SUM(B1 : B2)', 3, { B1: '1', B2: '2' }],
	['=SUM(1:B2)', error('#VALUE!')]
])

table('math', [
	['=SUM(1,2,3)', 6],
	['=SUM(A1:A3)', 1, { A1: '1', A2: "'2", A3: 'x' }],
	['=SUM("2",TRUE)', 3],
	['=SUM("x")', error('#VALUE!')],
	['=SUM(A1:A2)', error('#DIV/0!'), { A1: '1', A2: '=1/0' }],
	['=SUM(A:A)', 6, { A1: '1', A2: '2', A500: '3' }],
	['=SUM(1,)', 1],
	['=PRODUCT(2,3,4)', 24],
	['=SUMPRODUCT({1,2,3},{4,5,6})', 32],
	['=SUMPRODUCT(A1:A3,B1:B3)', 32, { A1: '1', A2: '2', A3: '3', B1: '4', B2: '5', B3: '6' }],
	['=SUMPRODUCT({1,2},{1,2,3})', error('#VALUE!')],
	['=ROUND(2.675,2)', 2.68],
	['=ROUND(-2.5)', -3],
	['=ROUND(1234.567,-2)', 1200],
	['=ROUND(1.005,2)', 1.01],
	['=ROUNDUP(3.2)', 4],
	['=ROUNDUP(-3.2)', -4],
	['=ROUNDUP(3.14159,3)', 3.142],
	['=ROUNDDOWN(3.9)', 3],
	['=ROUNDDOWN(-3.9)', -3],
	['=INT(-3.5)', -4],
	['=TRUNC(-3.5)', -3],
	['=TRUNC(3.14159,2)', 3.14],
	['=MOD(10,3)', 1],
	['=MOD(-1,3)', 2],
	['=MOD(1,-3)', -2],
	['=MOD(5,0)', error('#DIV/0!')],
	['=ABS(-4)', 4],
	['=POWER(2,10)', 1024],
	['=SQRT(16)', 4],
	['=SQRT(-1)', error('#NUM!')],
	['=EXP(0)', 1],
	['=LN(1)', 0],
	['=LN(0)', error('#NUM!')],
	['=LOG(8,2)', 3],
	['=LOG(100)', 2],
	['=LOG10(1000)', 3],
	['=PI()', Math.PI],
	['=CEILING(2.1)', 3],
	['=CEILING(2.5,2)', 4],
	['=CEILING(-2.5,1)', -2],
	['=FLOOR(2.9)', 2],
	['=FLOOR(7,5)', 5],
	['=FLOOR(-2.5)', -3],
	['=FLOOR(0.3,0.1)', 0.3],
	['=SIGN(-5)', -1],
	['=SIGN(0)', 0],
	['=RANDBETWEEN(4,4)', 4],
	['=ROUND("x")', error('#VALUE!')],
	['=ROUND(A1:A2)', [[1], [3]], { A1: '1.2', A2: '2.6' }]
])

table('statistics', [
	['=AVERAGE(1,2,3,4)', 2.5],
	['=AVERAGE(A1:A3)', 2, { A1: '1', A2: 'x', A3: '3' }],
	['=AVERAGE(A1:A2)', error('#DIV/0!')],
	['=COUNT(1,"a",A1:A3)', 3, { A1: '1', A2: 'x', A3: '3' }],
	['=COUNT(A1:A3)', 1, { A1: '1', A2: '=1/0', A3: 'TRUE' }],
	['=COUNTA(A1:A5)', 3, { A1: '1', A2: 'x', A4: '=""' }],
	['=COUNTBLANK(A1:A5)', 3, { A1: '1', A2: 'x', A4: '=""' }],
	['=MIN(A1:A2)', 0],
	['=MIN(3,1,2)', 1],
	['=MAX(3,1,2)', 3],
	['=MAX(A1:A3)', 7, { A1: '-1', A2: '7', A3: 'x' }],
	['=MEDIAN(1,2,3,4)', 2.5],
	['=MEDIAN(3,1,2)', 2],
	['=MEDIAN(A1)', error('#NUM!')],
	['=MODE(1,2,2,3,3)', 2],
	['=MODE(1,2,3)', error('#N/A')],
	['=STDEV(2,4,4,4,5,5,7,9)', 2.138089935299395],
	['=STDEVP(2,4,4,4,5,5,7,9)', 2],
	['=VAR(2,4,4,4,5,5,7,9)', 4.571428571428571],
	['=VARP(2,4,4,4,5,5,7,9)', 4],
	['=STDEV(1)', error('#DIV/0!')]
])

table('conditional aggregates', [
	['=SUMIF(A1:A6,">4",B1:B6)', 50, criteriaData],
	['=SUMIF(A1:A6,"<>5",B1:B6)', 190, criteriaData],
	['=SUMIF(A1:A6,">4")', 15, criteriaData],
	['=COUNTIF(A1:A6,"a*")', 1, criteriaData],
	['=COUNTIF(A1:A6,"?ANANA")', 1, criteriaData],
	['=COUNTIF(A1:A6,"")', 1, criteriaData],
	['=COUNTIF(A1:A6,"<>")', 5, criteriaData],
	['=COUNTIF(A1:A6,5)', 1, criteriaData],
	['=COUNTIF(A1:A6,">=5")', 2, criteriaData],
	['=COUNTIF(A1:A6,"apple")', 1, criteriaData],
	['=COUNTIF(A1:A6,">b")', 1, criteriaData],
	['=COUNTIF(A1:A3,">"&A2)', 1, criteriaData],
	['=SUMIFS(B1:B6,A1:A6,">1",A1:A6,"<10")', 20, criteriaData],
	['=SUMIFS(B1:B6,A1:A5,">1")', error('#VALUE!'), criteriaData],
	['=AVERAGEIF(A1:A6,">1")', 7.5, criteriaData],
	['=AVERAGEIF(A1:A6,">100")', error('#DIV/0!'), criteriaData],
	['=AVERAGEIFS(B1:B6,A1:A6,">0")', 20, criteriaData],
	['=COUNTIFS(A1:A6,">0",B1:B6,">15")', 2, criteriaData],
	['=MINIFS(B1:B6,A1:A6,">1")', 20, criteriaData],
	['=MAXIFS(B1:B6,A1:A6,">1")', 30, criteriaData],
	['=MAXIFS(B1:B6,A1:A6,">100")', 0, criteriaData],
	['=COUNTIF(A1:A3,">2026-01-01")', 1, { A1: '2025-06-01', A2: '2026-06-01' }],
	['=COUNTIF(A1:A3,"~*")', 1, { A1: '*', A2: 'x' }],
	['=SUM(COUNTIF(A1:A6,{"apple","Banana"}))', 2, criteriaData],
	['=COUNTIF(A1:A6,{">4";"a*"})', [[2], [1]], criteriaData],
	['=SUMIF(A1:A6,{">4";"<2"},B1:B6)', [[50], [10]], criteriaData]
])

table('logical', [
	['=IF(TRUE,1,2)', 1],
	['=IF(FALSE,1)', false],
	['=IF("abc",1,2)', error('#VALUE!')],
	['=IF(0,1/0,3)', 3],
	['=IF(A1:A2>1,"big","small")', [['small'], ['big']], { A1: '1', A2: '2' }],
	['=IFS(1>2,"a",2>1,"b")', 'b'],
	['=IFS(FALSE,1)', error('#N/A')],
	['=IFERROR(1/0,"x")', 'x'],
	['=IFERROR(5,"x")', 5],
	['=IFNA(NA(),1)', 1],
	['=IFNA(1/0,1)', error('#DIV/0!')],
	['=AND(TRUE,1)', true],
	['=AND(TRUE,0)', false],
	['=AND(A1:A2)', true, { A1: 'TRUE', A2: 'x' }],
	['=AND("x")', error('#VALUE!')],
	['=OR(FALSE,0)', false],
	['=OR(FALSE,1)', true],
	['=NOT(TRUE)', false],
	['=XOR(TRUE,TRUE,TRUE)', true],
	['=XOR(TRUE,TRUE)', false],
	['=SWITCH(2,1,"a",2,"b","c")', 'b'],
	['=SWITCH(9,1,"a","c")', 'c'],
	['=SWITCH(9,1,"a")', error('#N/A')],
	['=TRUE()', true]
])

table('information', [
	['=ISBLANK(A1)', true],
	['=ISBLANK(A1)', false, { A1: '0' }],
	['=ISNUMBER(1)', true],
	['=ISNUMBER("1")', false],
	['=ISTEXT("a")', true],
	['=ISERROR(1/0)', true],
	['=ISERROR(1)', false],
	['=ISNA(NA())', true],
	['=ISNA(1/0)', false],
	['=ISLOGICAL(TRUE)', true],
	['=ISLOGICAL(1)', false]
])

table('text', [
	['=CONCAT("a",1)', 'a1'],
	['=CONCATENATE("a","b",1)', 'ab1'],
	['=CONCATENATE(A1:B1)', 'xy', { A1: 'x', B1: 'y' }],
	['=TEXTJOIN(", ",TRUE,"a","","b")', 'a, b'],
	['=TEXTJOIN("-",FALSE,"a","","b")', 'a--b'],
	['=TEXTJOIN("-",TRUE,A1:A3)', 'x-z', { A1: 'x', A3: 'z' }],
	['=LEFT("hello",2)', 'he'],
	['=LEFT("hello")', 'h'],
	['=LEFT("hello",-1)', error('#VALUE!')],
	['=RIGHT("hello",3)', 'llo'],
	['=MID("hello",2,3)', 'ell'],
	['=MID("hello",0,3)', error('#VALUE!')],
	['=LEN("hello")', 5],
	['=LEN(1/4)', 4],
	['=LOWER("ABC")', 'abc'],
	['=UPPER("abc")', 'ABC'],
	['=PROPER("hello wORLD o\'neil")', "Hello World O'Neil"],
	['=TRIM("  a   b  ")', 'a b'],
	['=SUBSTITUTE("a-b-c","-","+")', 'a+b+c'],
	['=SUBSTITUTE("a-b-c","-","+",2)', 'a-b+c'],
	['=REPLACE("abcdef",2,3,"X")', 'aXef'],
	['=FIND("b","abcb")', 2],
	['=FIND("b","abcb",3)', 4],
	['=FIND("B","abc")', error('#VALUE!')],
	['=SEARCH("B","abc")', 2],
	['=SEARCH("c*","abcd")', 3],
	['=SEARCH("?d","abcd")', 3],
	['=TEXT(0.256,"0.0%")', '25.6%'],
	['=TEXT(1234.5678,"#,##0.00")', '1,234.57'],
	['=TEXT(5,"000")', '005'],
	['=TEXT(1234567,"0.00E+00")', '1.23E+06'],
	['=TEXT(-5,"0.00;(0.00)")', '(5.00)'],
	['=TEXT(1234.5,"$#,##0.00")', '$1,234.50'],
	['=TEXT(1500000,"#,##0,")', '1,500'],
	['=TEXT(1234567,"0.0,,")', '1.2'],
	['=TEXT(1234567,"#,##0.0,,""M""")', '1.2M'],
	['=TEXT(1/3,"# ?/?")', '1/3'],
	['=TEXT(1.5,"# ?/?")', '1 1/2'],
	['=TEXT(1.375,"# ?/8")', '1 3/8'],
	['=TEXT(DATE(2026,12,10),"yyyy-mm-dd")', '2026-12-10'],
	['=TEXT(DATE(2026,1,5),"ddd, mmm d")', 'Mon, Jan 5'],
	['=TEXT(DATE(2026,12,10),"dddd d mmmm yyyy")', 'Thursday 10 December 2026'],
	['=TEXT(0.5,"h:mm AM/PM")', '12:00 PM'],
	['=TEXT(TIME(13,5,9),"hh:mm:ss")', '13:05:09'],
	['=TEXT(1.5,"[h]:mm")', '36:00'],
	['=TEXT("abc","0.00")', 'abc'],
	// The same code language as a cell's custom format (format-code.ts), always in English marks.
	['=TEXT(-1234.5,"#,##0.00;[Red](#,##0.00)")', '(1,234.50)'],
	['=TEXT(123456789,"000-00-0000")', '123-45-6789'],
	['=TEXT(0,"0;-0;""zero""")', 'zero'],
	['=TEXT("abc","@"" kg""")', 'abc kg'],
	['=TEXT(2500,"[>=1000]0.0,""K"";0")', '2.5K'],
	['=TEXT(0.5,"[h]:mm:ss")', '12:00:00'],
	['=TEXT(1234.5,"General")', '1234.5'],
	// Letters that aren't codes show as typed in TEXT (a cell's format refuses them).
	['=TEXT(5,"0 kg")', '5 kg'],
	['=TEXT(5,"")', ''],
	['=TEXT(5,"""open")', error('#VALUE!')],
	['=TEXT(5,"0;0;0;0;0")', error('#VALUE!')],
	['=VALUE("1,234.5")', 1234.5],
	['=VALUE("12%")', 0.12],
	['=VALUE("2026-12-10")', 46366],
	['=VALUE("abc")', error('#VALUE!')],
	['=REPT("ab",3)', 'ababab'],
	['=REPT("ab",-1)', error('#VALUE!')],
	['=SPLIT("a,b,,c",",")', [['a', 'b', 'c']]],
	['=SPLIT("1 2"," ")', [[1, 2]]],
	['=SPLIT("a-b+c","-+")', [['a', 'b', 'c']]],
	['=SPLIT("a-+b","-+",FALSE)', [['a', 'b']]],
	['=UPPER(A1:A2)', [['X'], ['Y']], { A1: 'x', A2: 'y' }]
])

table('dates', [
	['=DATE(2026,12,10)', day(46366)],
	['=DATE(2026,13,1)', day(46388)],
	['=DATE(126,1,1)', day(46023)],
	['=DATE(2026,1,0)', day(46022)],
	['=TIME(12,0,0)', 0.5],
	['=TIME(25,0,0)', 1 / 24],
	['=YEAR(46366)', 2026],
	['=MONTH(46366)', 12],
	['=DAY(46366)', 10],
	['=YEAR("2026-12-10")', 2026],
	['=YEAR(-1)', error('#NUM!')],
	['=HOUR(0.75)', 18],
	['=MINUTE(TIME(1,30,0))', 30],
	['=SECOND(TIME(1,2,3))', 3],
	['=WEEKDAY(DATE(2026,12,10))', 5],
	['=WEEKDAY(DATE(2026,12,10),2)', 4],
	['=WEEKDAY(DATE(2026,12,10),3)', 3],
	['=WEEKDAY(DATE(2026,12,10),9)', error('#NUM!')],
	['=WEEKNUM(DATE(2026,1,1))', 1],
	['=WEEKNUM(DATE(2026,12,10))', 50],
	['=WEEKNUM(DATE(2026,12,10),21)', 50],
	['=WEEKNUM(DATE(2027,1,1),21)', 53],
	['=EDATE(DATE(2026,1,31),1)', day(46081)],
	['=EDATE(DATE(2026,3,31),-1)', day(46081)],
	['=EOMONTH(DATE(2026,1,15),0)', day(46053)],
	['=EOMONTH(DATE(2026,1,15),1)', day(46081)],
	['=DATEDIF(DATE(2020,1,15),DATE(2026,12,10),"Y")', 6],
	['=DATEDIF(DATE(2020,1,15),DATE(2026,12,10),"M")', 82],
	['=DATEDIF(DATE(2020,1,15),DATE(2026,12,10),"D")', 2521],
	['=DATEDIF(DATE(2020,1,15),DATE(2026,12,10),"YM")', 10],
	['=DATEDIF(DATE(2020,1,15),DATE(2026,12,10),"MD")', 25],
	['=DATEDIF(DATE(2020,1,15),DATE(2026,12,10),"YD")', 329],
	['=DATEDIF(DATE(2026,1,2),DATE(2026,1,1),"D")', error('#NUM!')],
	['=DAYS(DATE(2026,12,10),DATE(2026,1,1))', 343],
	['=NETWORKDAYS(DATE(2026,12,1),DATE(2026,12,31))', 23],
	['=NETWORKDAYS(DATE(2026,12,1),DATE(2026,12,31),DATE(2026,12,25))', 22],
	['=NETWORKDAYS(DATE(2026,12,31),DATE(2026,12,1))', -23],
	['=DATEVALUE("2026-12-10")', day(46366)],
	['=DATEVALUE("10/12/2026")', day(46366)],
	['=A1+1', 46367, { A1: '2026-12-10' }]
])

table('lookup', [
	['=VLOOKUP(3,{1,"a";2,"b";3,"c"},2,FALSE)', 'c'],
	['=VLOOKUP(2.5,{1,"a";2,"b";3,"c"},2,TRUE)', 'b'],
	['=VLOOKUP(2.5,{1,"a";2,"b";3,"c"},2)', 'b'],
	['=VLOOKUP(9,{1,"a";2,"b"},2,FALSE)', error('#N/A')],
	['=VLOOKUP("B*",{"apple",1;"banana",2},2,FALSE)', 2],
	['=VLOOKUP("BANANA",{"apple",1;"banana",2},2,FALSE)', 2],
	['=VLOOKUP(1,{1,"a"},3,FALSE)', error('#REF!')],
	['=VLOOKUP(1,{1,"a"},0,FALSE)', error('#VALUE!')],
	['=VLOOKUP("x",A1:B3,2,FALSE)', 20, { A1: 'w', B1: '10', A2: 'x', B2: '20' }],
	['=HLOOKUP(2,{1,2,3;"a","b","c"},2,FALSE)', 'b'],
	['=XLOOKUP("b",{"a";"b";"c"},{1;2;3})', 2],
	['=XLOOKUP("z",{"a";"b"},{1;2},"none")', 'none'],
	['=XLOOKUP("z",{"a";"b"},{1;2})', error('#N/A')],
	['=XLOOKUP("z",{"a";"b"},{1;2},,0)', error('#N/A')],
	['=XLOOKUP(2.5,{1;2;3},{10;20;30},,-1)', 20],
	['=XLOOKUP(2.5,{1;2;3},{10;20;30},,1)', 30],
	['=XLOOKUP("a",{"a";"b";"a"},{1;2;3},,0,-1)', 3],
	['=XLOOKUP("b",{"a","b"},{1,2;3,4})', [[2], [4]]],
	['=XLOOKUP("b",{"a";"b"},{1,2;3,4})', [[3, 4]]],
	['=INDEX({1,2;3,4},2,1)', 3],
	['=INDEX({1,2,3},2)', 2],
	['=INDEX(A1:B2,0,2)', [[2], [4]], { A1: '1', B1: '2', A2: '3', B2: '4' }],
	['=INDEX(A1:B2,3,1)', error('#NUM!'), { A1: '1' }],
	['=ROW(INDEX(A1:A5,3))', 3],
	['=MATCH(3,{1,2,3,4},0)', 3],
	['=MATCH(2.5,{1,2,3})', 2],
	['=MATCH(2.5,{3,2,1},-1)', 1],
	['=MATCH("b?",{"ax","by"},0)', 2],
	['=MATCH(9,{1,2},0)', error('#N/A')],
	['=XMATCH(3,{1,2,3})', 3],
	['=XMATCH(2.5,{1,2,3},1)', 3],
	['=LOOKUP(2.5,{1,2,3},{"a","b","c"})', 'b'],
	['=LOOKUP(2,{1,2,3;"a","b","c"})', 'b'],
	['=ROW(B5)', 5],
	['=ROW()', 1000],
	['=COLUMN(C1)', 3],
	['=ROW(A1:A3)', [[1], [2], [3]]],
	['=ROWS(A1:B3)', 3],
	['=COLUMNS(A1:B3)', 2],
	['=ROWS({1;2;3;4})', 4],
	['=ROWS(SEQUENCE(2000000))', error('#NUM!')],
	['=COLUMNS(1/0)', error('#DIV/0!')],
	['=CHOOSE(2,"a","b","c")', 'b'],
	['=CHOOSE(4,"a","b","c")', error('#NUM!')]
])

table('arrays', [
	['=UNIQUE({1;2;1;3})', [[1], [2], [3]]],
	['=UNIQUE({"a";"A";"a"})', [['a'], ['A']]],
	['=UNIQUE({1;2;1;3},FALSE,TRUE)', [[2], [3]]],
	['=SORT({3;1;2})', [[1], [2], [3]]],
	['=SORT({3;1;2},1,FALSE)', [[3], [2], [1]]],
	['=SORT({"b",1;"a",2;"c",0},2,TRUE)', [['c', 0], ['b', 1], ['a', 2]]],
	['=SORT(A1:A4)', [[1], [2], ['x'], [null]], { A1: 'x', A2: '2', A4: '1' }],
	['=FILTER({1;2;3;4},{1;2;3;4}>2)', [[3], [4]]],
	['=FILTER({1;2},{FALSE;FALSE})', error('#N/A')],
	['=FILTER({1;2;3},{TRUE;FALSE})', error('#VALUE!')],
	['=TRANSPOSE({1,2,3})', [[1], [2], [3]]],
	['=SEQUENCE(2,3)', [[1, 2, 3], [4, 5, 6]]],
	['=SEQUENCE(3,1,10,5)', [[10], [15], [20]]],
	['=SEQUENCE(0)', error('#VALUE!')],
	['=SEQUENCE(1e6,1e4)', error('#NUM!')],
	['=ARRAYFORMULA(A1:A2*2)', [[2], [4]], { A1: '1', A2: '2' }]
])

table('financial', [
	['=PMT(0.05/12,60,10000)', -188.71233644010877],
	['=PMT(0,10,1000)', -100],
	['=FV(0.05/12,60,-200)', 13601.216568168675],
	['=PV(0.05/12,60,-200)', 10598.141264785496],
	['=NPV(0.1,-1000,300,400,500)', -19.124376750222098],
	['=NPV(0.1,A1:A2)', 4 / 1.1 + 5 / 1.21, { A1: '4', A2: '5' }],
	['=IRR({-1000,300,400,500})', 0.08896339462736279],
	['=RATE(10,-100,800)', 0.042774978035111766],
	['=RATE(360,-1000,150000)', 0.0058502533767596674],
	['=PMT(0.05,0,1000)', error('#NUM!')]
])

table('ranks and percentiles', [
	['=LARGE({3,1,4,1,5},2)', 4],
	['=LARGE(A1:A4,1)', 9, { A1: '2', A2: 'x', A3: '9', A4: '5' }],
	['=LARGE({1,2},3)', error('#NUM!')],
	['=SMALL({3,1,4,1,5},2)', 1],
	['=SMALL({3,1,4},0)', error('#NUM!')],
	['=RANK(4,{3,1,4,1,5})', 2],
	['=RANK(4,{3,1,4,1,5},1)', 4],
	['=RANK.EQ(1,{3,1,4,1,5})', 4],
	['=RANK.AVG(1,{3,1,4,1,5})', 4.5],
	['=RANK(2,{3,1,4})', error('#N/A')],
	['=PERCENTILE({1,2,3,4},0.3)', 1.9],
	['=PERCENTILE.INC({1,2,3,4},1)', 4],
	['=PERCENTILE({1,2,3,4},1.5)', error('#NUM!')],
	['=PERCENTILE.EXC({1,2,3,4},0.3)', 1.5],
	['=PERCENTILE.EXC({1,2,3,4},0.1)', error('#NUM!')],
	['=QUARTILE({1,2,3,4,5,6,7,8},1)', 2.75],
	['=QUARTILE({1,2,3,4,5,6,7,8},4)', 8],
	['=QUARTILE({1,2,3},5)', error('#NUM!')],
	['=PERCENTRANK({1,2,3,4},3)', 0.666],
	['=PERCENTRANK({1,2,3,4},3,2)', 0.66],
	['=PERCENTRANK({1,2,3,4},2.5)', 0.5],
	['=PERCENTRANK({1,2,3,4},5)', error('#N/A')]
])

table('more statistics', [
	['=COUNTUNIQUE(1,1,"a",A1:A3)', 3, { A1: '1', A3: '2' }],
	['=AVERAGEA(A1:A4)', 1.5, { A1: '2', A2: 'x', A3: 'TRUE', A4: '3' }],
	['=MAXA(A1:A2)', 0, { A1: '-1', A2: 'x' }],
	['=MAXA(A1:A2)', 1, { A1: 'TRUE', A2: '0.5' }],
	['=MINA(A1:A2)', 0, { A1: '1', A2: 'x' }],
	['=SUMSQ(3,4)', 25],
	['=SUMSQ(A1:A2)', 9, { A1: '3', A2: 'x' }],
	['=CORREL({2,4,5,4},{1,2,3,4})', 0.7181848464596079],
	['=CORREL({1,2},{1,2,3})', error('#N/A')],
	['=SLOPE({2,4,5,4},{1,2,3,4})', 0.7],
	['=SLOPE({1,2},{3,3})', error('#DIV/0!')],
	['=INTERCEPT({2,4,5,4},{1,2,3,4})', 2],
	['=FORECAST(5,{2,4,5,4},{1,2,3,4})', 5.5],
	['=FORECAST.LINEAR(0,{2,4,5,4},{1,2,3,4})', 2],
	['=SLOPE(A1:A3,B1:B3)', 2, { A1: '2', A2: 'x', A3: '6', B1: '1', B2: '2', B3: '3' }],
	['=GEOMEAN(2,8)', 4],
	['=GEOMEAN(1,0)', error('#NUM!')],
	['=HARMEAN(1,2,4)', 12 / 7]
])

table('more math', [
	['=QUOTIENT(7,2)', 3],
	['=QUOTIENT(-7,2)', -3],
	['=QUOTIENT(1,0)', error('#DIV/0!')],
	['=GCD(24,36)', 12],
	['=GCD(-1,2)', error('#NUM!')],
	['=LCM(4,6)', 12],
	['=LCM(3,4,6)', 12],
	['=FACT(5)', 120],
	['=FACT(0)', 1],
	['=FACT(-1)', error('#NUM!')],
	['=COMBIN(10,3)', 120],
	['=COMBIN(3,5)', error('#NUM!')],
	['=DEGREES(PI())', 180],
	['=RADIANS(180)', Math.PI],
	['=SIN(PI()/2)', 1],
	['=COS(0)', 1],
	['=ROUND(TAN(PI()/4),10)', 1],
	['=ASIN(1)', Math.PI / 2],
	['=ACOS(2)', error('#NUM!')],
	['=ATAN(1)', Math.PI / 4],
	['=ATAN2(1,1)', Math.PI / 4],
	['=ATAN2(0,1)', Math.PI / 2],
	['=ATAN2(-1,0)', Math.PI],
	['=ATAN2(0,0)', error('#DIV/0!')],
	['=MROUND(10,3)', 9],
	['=MROUND(-10,-3)', -9],
	['=MROUND(1.3,0.2)', 1.4],
	['=MROUND(5,-2)', error('#NUM!')],
	['=EVEN(1.5)', 2],
	['=EVEN(3)', 4],
	['=EVEN(-1)', -2],
	['=ODD(0)', 1],
	['=ODD(1.5)', 3],
	['=ODD(-2)', -3],
	['=ISEVEN(2.5)', true],
	['=ISODD(-3)', true],
	['=ISEVEN("x")', error('#VALUE!')]
])

table('more text', [
	['=CHAR(65)', 'A'],
	['=CHAR(0)', error('#VALUE!')],
	['=CODE("abc")', 97],
	['=CODE("")', error('#VALUE!')],
	['=EXACT("a","A")', false],
	['=EXACT("a","a")', true],
	['=FIXED(1234.567)', '1,234.57'],
	['=FIXED(1234.567,1)', '1,234.6'],
	['=FIXED(1234.567,-1)', '1,230'],
	['=FIXED(-1234.567,-1,TRUE)', '-1230'],
	['=FIXED(2.5,0)', '3'],
	['=FIXED(0,100.9)', `0.${'0'.repeat(100)}`],
	// (More decimals than a number can be written with.)
	['=FIXED(2,101)', { error: '#VALUE!' }],
	['=JOIN("-",{1,2,3})', '1-2-3'],
	['=JOIN(",",A1:A3,"z")', '1,,3,z', { A1: '1', A3: '3' }],
	['=REGEXMATCH("Hello","^H")', true],
	['=REGEXMATCH("Hello","(?i)^h")', true],
	['=REGEXMATCH(123,"2")', error('#VALUE!')],
	['=REGEXMATCH("a","(")', error('#REF!')],
	['=REGEXEXTRACT("abc123def","\\d+")', '123'],
	['=REGEXEXTRACT("John Smith","(\\w+) (\\w+)")', [['John', 'Smith']]],
	['=REGEXEXTRACT("abc","x")', error('#N/A')],
	['=REGEXREPLACE("a1b2","\\d","#")', 'a#b#'],
	['=REGEXREPLACE("John Smith","(\\w+) (\\w+)","$2, $1")', 'Smith, John'],
	['=T("a")', 'a'],
	['=T(1)', ''],
	['=N("5")', 0],
	['=N(TRUE)', 1],
	['=N(7)', 7]
])

table('references built from values', [
	['=OFFSET(A1,1,1)', 4, { A1: '1', A2: '2', B2: '4' }],
	['=OFFSET(A1,0,0,2,2)', [[1, 3], [2, 4]], { A1: '1', A2: '2', B1: '3', B2: '4' }],
	['=SUM(OFFSET(A1,1,0,3))', 9, { A1: '1', A2: '2', A3: '3', A4: '4' }],
	['=OFFSET(A1,-1,0)', error('#REF!')],
	['=ROWS(OFFSET(A1,0,0,5,2))', 5],
	['=INDIRECT("A2")', 2, { A2: '2' }],
	['=INDIRECT(C1)', 4, { C1: 'B2', B2: '4' }],
	['=SUM(INDIRECT("A1:A3"))', 6, { A1: '1', A2: '2', A3: '3' }],
	["=INDIRECT(\"'Sheet 1'!B1\")", 5, { B1: '5' }],
	['=INDIRECT("R2C1",FALSE)', 2, { A2: '2' }],
	['=INDIRECT("not a reference")', error('#REF!')],
	['=ADDRESS(3,2)', '$B$3'],
	['=ADDRESS(3,2,2)', 'B$3'],
	['=ADDRESS(3,2,3)', '$B3'],
	['=ADDRESS(3,2,4)', 'B3'],
	['=ADDRESS(3,2,1,FALSE)', 'R3C2'],
	['=ADDRESS(3,2,4,FALSE)', 'R[3]C[2]'],
	['=ADDRESS(1,28)', '$AB$1'],
	['=ADDRESS(1,1,1,TRUE,"Sheet 2")', "'Sheet 2'!$A$1"]
])

table('more arrays and information', [
	['=FLATTEN({1,2;3,4})', [[1], [2], [3], [4]]],
	['=FLATTEN(A1:B2)', [[1], [null], [3], [4]], { A1: '1', A2: '3', B2: '4' }],
	['=CHOOSECOLS({1,2,3;4,5,6},3,1)', [[3, 1], [6, 4]]],
	['=CHOOSECOLS({1,2,3},-1)', 3],
	['=CHOOSECOLS({1,2,3},4)', error('#VALUE!')],
	['=CHOOSEROWS({1;2;3},-1)', 3],
	['=HSTACK({1;2},{3;4})', [[1, 3], [2, 4]]],
	['=VSTACK({1,2},{3,4})', [[1, 2], [3, 4]]],
	['=ISNA(INDEX(HSTACK({1;2},3),2,2))', true],
	['=ISREF(A1)', true],
	['=ISREF("A1")', false],
	['=ISREF(INDIRECT("A1"))', true],
	['=ISFORMULA(A1)', true, { A1: '=1' }],
	['=ISFORMULA(A1)', false, { A1: '1' }],
	['=TYPE(1)', 1],
	['=TYPE("a")', 2],
	['=TYPE(TRUE)', 4],
	['=TYPE(1/0)', 16],
	['=TYPE({1,2})', 64],
	['=ERROR.TYPE(1/0)', 2],
	['=ERROR.TYPE(NA())', 7],
	['=ERROR.TYPE(1)', error('#N/A')],
	['=NA()', error('#N/A')]
])

table('names and errors', [
	['=NOSUCHFUNCTION(1)', error('#NAME?')],
	['=nosuchname+1', error('#NAME?')],
	['=Missing!A1', error('#REF!')],
	['=ROUND()', error('#N/A')],
	['=#REF!', error('#REF!')],
	['=sum(1,2)', 3],
	['=LOG10(100)', 2]
])

test('TODAY, NOW and RAND read the clock and random source given to the workbook', () => {
	const options = { now: () => new Date(2026, 11, 10, 18, 0, 0), random: () => 0.5 }
	// A date function answers a date, calculating as its serial (rule 20).
	expect(calc('=TODAY()', {}, options)).toEqual(dateValue(46366, 'date'))
	expect((calc('=NOW()', {}, options) as { serial: number }).serial).toBeCloseTo(46366.75, 9)
	expect(calc('=RAND()', {}, options)).toBe(0.5)
	expect(calc('=RANDBETWEEN(1,10)', {}, options)).toBe(6)
})

describe('TODAY and NOW with a format', () => {
	const options = { now: () => new Date(2026, 11, 21, 9, 5, 7) }
	test.each([
		['=TODAY("DD-MM-YYYY")', '21-12-2026'],
		['=TODAY("D.M.YY")', '21.12.26'],
		['=TODAY("YYYY-MM-DDTHH:mm")', '2026-12-21T09:05'],
		['=TODAY("[Week of] D/M")', 'Week of 21/12'],
		['=NOW("DD-MM-YYYY HH:mm:ss")', '21-12-2026 09:05:07'],
		['=NOW("h:mm a")', '9:05 am'],
		['="Signed " & TODAY("DD-MM-YYYY")', 'Signed 21-12-2026']
	])('%s', (formula, text) => {
		expect(calc(formula, {}, options)).toBe(text)
	})

	test('the format may come from a cell, and an empty one is none', () => {
		expect(calc('=TODAY(A1)', { A1: 'MM/YYYY' }, options)).toBe('12/2026')
		expect(calc('=TODAY("")', {}, options)).toEqual(dateValue(46377, 'date'))
	})

	test('it agrees with TEXT, whose codes are a spreadsheet’s, whatever their case', () => {
		expect(calc('=TEXT(TODAY(), "dd-mm-yyyy")', {}, options)).toBe('21-12-2026')
		expect(calc('=TEXT(TODAY(), "DD-MM-YYYY")', {}, options)).toBe('21-12-2026')
	})

	test('a format it can’t read is an error that says how to write it', () => {
		expect(calc('=TODAY("dd-mm-yyyy")', {}, options)).toMatchObject({ error: '#VALUE!', message: expect.stringContaining('"DD-MM-YYYY"') })
		expect(calc('=NOW("dddd dd/mm/yy hh:mm:ss")', {}, options)).toMatchObject({ message: expect.stringContaining('"dddd DD/MM/YY hh:mm:ss"') })
		expect(calc('=TODAY("den D. MMMM")', {}, options)).toMatchObject({ error: '#VALUE!', message: expect.stringContaining('[den]') })
		expect(calc('=TODAY("DD", 1)', {}, options)).toMatchObject({ error: '#N/A' })
	})
})
