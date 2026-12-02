import test from "node:test";
import assert from "node:assert/strict";
import { evaluateSpreadsheetFormula } from "../lib/spreadsheet-formulas.ts";

const columns = ["Region", "Sales", "Orders", "Note"];
const rows = [
  { Region: "North", Sales: "100", Orders: "2", Note: "  alpha  " },
  { Region: "South", Sales: "200", Orders: "3", Note: "beta" },
  { Region: "North", Sales: "300", Orders: "4", Note: "gamma" },
  { Region: "West", Sales: "50", Orders: "1", Note: "" }
];

const calc = (formula) => evaluateSpreadsheetFormula(formula, rows, columns);

test("calculates core aggregate formulas", () => {
  assert.equal(calc("=SUM(B2:B5)"), "650");
  assert.equal(calc("=AVERAGE(B2:B5)"), "162.5");
  assert.equal(calc("=COUNT(B2:B5)"), "4");
  assert.equal(calc("=COUNTA(A2:A5)"), "4");
  assert.equal(calc("=MIN(B2:B5)"), "50");
  assert.equal(calc("=MAX(B2:B5)"), "300");
});

test("supports conditional aggregates and comparison criteria", () => {
  assert.equal(calc('=SUMIF(A2:A5,"North",B2:B5)'), "400");
  assert.equal(calc('=COUNTIF(B2:B5,">100")'), "2");
  assert.equal(calc('=AVERAGEIF(A2:A5,"North",B2:B5)'), "200");
});

test("supports IF, text functions, CONCAT and ROUND", () => {
  assert.equal(calc('=IF(B2>50,"Pass","Fail")'), "Pass");
  assert.equal(calc("=LEFT(A2,3)"), "Nor");
  assert.equal(calc("=RIGHT(A2,2)"), "th");
  assert.equal(calc("=LEN(A2)"), "5");
  assert.equal(calc("=TRIM(D2)"), "alpha");
  assert.equal(calc('=CONCAT(A2,"-",B2)'), "North-100");
  assert.equal(calc("=ROUND(12.345,2)"), "12.35");
});

test("rejects malformed and out-of-page references safely", () => {
  assert.throws(() => calc("SUM(B2:B5)"), /Start a formula with =/);
  assert.throws(() => calc("=SUM(Z2:Z5)"), /stay inside/);
  assert.throws(() => calc("=UNKNOWN(B2:B5)"), /not supported/);
});

test("supports blank counting, text case and additional numeric functions", () => {
  assert.equal(calc("=COUNTBLANK(D2:D5)"), "1");
  assert.equal(calc("=UPPER(A2)"), "NORTH");
  assert.equal(calc("=LOWER(A2)"), "north");
  assert.equal(calc('=PROPER("north east")'), "North East");
  assert.equal(calc('=PROPER("north-east_sales")'), "North-East_Sales");
  assert.equal(calc('=CONCATENATE(A2,"-","Q1")'), "North-Q1");
  assert.equal(calc("=ABS(-12.5)"), "12.5");
  assert.equal(calc("=SQRT(81)"), "9");
  assert.equal(calc("=POWER(2,5)"), "32");
  assert.equal(calc("=MOD(17,5)"), "2");
  assert.equal(calc("=ROUNDUP(12.341,2)"), "12.35");
  assert.equal(calc("=ROUNDDOWN(12.349,2)"), "12.34");
});


test("supports multi-criteria SUMIFS, COUNTIFS and AVERAGEIFS", () => {
  assert.equal(calc('=SUMIFS(B2:B5,A2:A5,"North",C2:C5,">2")'), "300");
  assert.equal(calc('=COUNTIFS(A2:A5,"North",C2:C5,">2")'), "1");
  assert.equal(calc('=AVERAGEIFS(B2:B5,A2:A5,"North",C2:C5,">2")'), "300");
});


test("COUNTIF and COUNTIFS count matched blank cells", () => {
  const blankRows = [{Region:"North",Sales:""},{Region:"",Sales:"10"},{Region:"North",Sales:"20"}];
  const blankCalc = (formula) => evaluateSpreadsheetFormula(formula, blankRows, ["Region","Sales"]);
  assert.equal(blankCalc('=COUNTIF(B2:B4,"")'), "1");
  assert.equal(blankCalc('=COUNTIF(A2:A4,"North")'), "2");
  assert.equal(blankCalc('=COUNTIFS(A2:A4,"",B2:B4,">0")'), "1");
});



test("supports bounded exact-match lookup and INDEX/MATCH formulas", () => {
  assert.equal(calc('=VLOOKUP("South",A2:B5,2,FALSE)'), "200");
  assert.equal(calc('=VLOOKUP("West",A2:B5,2,0)'), "50");
  assert.equal(calc('=INDEX(B2:B5,3)'), "300");
  assert.equal(calc('=INDEX(A2:B5,2,2)'), "200");
  assert.equal(calc('=MATCH("West",A2:A5,0)'), "4");
  assert.equal(calc('=XLOOKUP("South",A2:A5,B2:B5,"not found")'), "200");
  assert.equal(calc('=XLOOKUP("Missing",A2:A5,B2:B5,"not found")'), "not found");
  assert.equal(calc('=XLOOKUP("North",A2:A5,B2:B5,"not found",0,-1)'), "300");
});

test("lookup functions reject approximate matching and mismatched ranges", () => {
  assert.throws(() => calc('=VLOOKUP("South",A2:B5,2,TRUE)'), /exact matches only/);
  assert.throws(() => calc('=XLOOKUP("North",A2:A5,B2:B4)'), /same number of cells/);
  assert.throws(() => calc('=MATCH("North",A2:A5,1)'), /exact match type 0/);
  assert.throws(() => calc('=INDEX(B2:B5,99)'), /outside/);
});

test("supports bounded MEDIAN and COUNTUNIQUE for analyst summaries", () => {
  assert.equal(calc("=MEDIAN(B2:B5)"), "150");
  assert.equal(calc("=COUNTUNIQUE(A2:A5)"), "3");
  const sample = [
    { Region: "North", Sales: "10" },
    { Region: "north", Sales: "20" },
    { Region: "  ", Sales: "" },
    { Region: "South", Sales: "not numeric" },
    { Region: "South", Sales: "40" },
    { Region: "South", Sales: "60" }
  ];
  const sampleCalc = formula => evaluateSpreadsheetFormula(formula, sample, columns);
  assert.equal(sampleCalc("=COUNTUNIQUE(A2:A7)"), "2");
  assert.equal(sampleCalc("=MEDIAN(B2:B7)"), "30");
  assert.equal(sampleCalc("=MEDIAN(B2:B4)"), "15");
  assert.equal(sampleCalc("=MEDIAN(B4:B4)"), "0");
  assert.throws(() => calc("=MEDIAN(B2:B5,C2:C5)"), /one cell range/);
  assert.throws(() => calc("=COUNTUNIQUE(A2)"), /one cell range/);
});
