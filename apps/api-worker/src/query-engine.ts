export type QueryRow = Record<string, string | number | null>;
export function extractJoinDatasetToken(sql:string):string|null { return sql.match(/\bJOIN\s+dataset_([a-f0-9]{32})\b/i)?.[1]?.toLowerCase()||null; }
type Condition = { column: string; operator: string; value?: string | number; valueType?: "STRING" | "NUMBER"; values?: { value: string | number; valueType: "STRING" | "NUMBER" }[] };
const cleanIdentifier = (value: string) => value.replace(/^[`"\[]|[`"\]]$/g, "");
function resolveColumn(name: string, columns: string[]) { const cleaned = cleanIdentifier(name); const actual = columns.find(column => column.toLowerCase() === cleaned.toLowerCase()); if (!actual) throw new Error("Unknown column: " + cleaned); return actual; }
function maskQuotedLiterals(sql:string){let out="",quote="",i=0;while(i<sql.length){const ch=sql[i];if(quote){out+=" ";if(ch===quote){if(sql[i+1]===quote){out+=" ";i+=2;continue;}quote="";}i++;continue;}if(ch==="'"||ch==='"'){quote=ch;out+=" ";i++;continue;}out+=ch;i++;}return out;}
function stripSqlComments(sql:string){let out="",quote="",i=0;while(i<sql.length){const ch=sql[i];if(quote){out+=ch;if(ch===quote){if(sql[i+1]===quote){out+=sql[i+1];i+=2;continue;}quote="";}i++;continue;}if(ch==="'"||ch==='"'){quote=ch;out+=ch;i++;continue;}if(ch==="-"&&sql[i+1]==="-"){while(i<sql.length&&sql[i]!=="\n"&&sql[i]!=="\r")i++;continue;}if(ch==="/"&&sql[i+1]==="*"){const end=sql.indexOf("*/",i+2);if(end===-1)throw new Error("Unterminated SQL block comment.");i=end+2;out+=" ";continue;}out+=ch;i++;}return out;}
const splitLogical = (value: string, operator: "AND" | "OR") => {
  const parts: string[] = [];
  let start=0,quote="",depth=0,i=0,betweenPending=false;
  while(i<value.length){
    const char=value[i];
    if(quote){if(char===quote){if(value[i+1]===quote){i+=2;continue;}quote="";}i++;continue;}
    if(char==="'"||char==='"'){quote=char;i++;continue;}
    if(char==="("){depth++;i++;continue;}
    if(char===")"){depth=Math.max(0,depth-1);i++;continue;}
    if(depth===0&&operator==="AND"&&/^BETWEEN\\b/i.test(value.slice(i))&&(i===0||/\\s/.test(value[i-1]))){betweenPending=true;i+=7;continue;}
    if(depth===0&&value.slice(i,i+operator.length).toUpperCase()===operator&&(i===0||/\\s/.test(value[i-1]))&&(i+operator.length===value.length||/\\s/.test(value[i+operator.length]))){
      if(operator==="AND"&&betweenPending){betweenPending=false;i+=operator.length;continue;}
      parts.push(value.slice(start,i).trim());i+=operator.length;start=i;continue;
    }
    i++;
  }
  parts.push(value.slice(start).trim());
  return parts.filter(Boolean);
};
function splitSqlList(source: string): string[] {
  const parts: string[] = [];
  let start = 0, quote = "", i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (quote) {
      if (ch === quote) {
        if (source[i + 1] === quote) { i += 2; continue; }
        quote = "";
      }
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; i++; continue; }
    if (ch === "(" || ch === ")") throw new Error("Nested expressions are not supported in IN lists.");
    if (ch === ",") { parts.push(source.slice(start, i).trim()); start = i + 1; }
    i++;
  }
  if (quote) throw new Error("Unclosed quoted value in IN list.");
  parts.push(source.slice(start).trim());
  return parts;
}
function parseCondition(source: string, columns: string[]): Condition {
  const inMatch = source.match(/^([\w\s."\x60\[\]-]+?)\s+(NOT\s+)?IN\s*\(([\s\S]*)\)$/i);
  if (inMatch) {
    const column = resolveColumn(inMatch[1].trim(), columns);
    const items = splitSqlList(inMatch[3]);
    if (!items.length || items.some(item => !item)) throw new Error("IN list must contain one or more literals.");
    if (items.length > 50) throw new Error("IN lists are limited to 50 literals.");
    const values = items.map(item => {
      const single = item.match(/^'((?:''|[^'])*)'$/);
      const double = item.match(/^"((?:""|[^"])*)"$/);
      if (single) return { value: single[1].replace(/''/g, "'"), valueType: "STRING" as const };
      if (double) return { value: double[1].replace(/""/g, '"'), valueType: "STRING" as const };
      if (/^-?\d+(?:\.\d+)?$/.test(item)) {
        const value = Number(item);
        if (Number.isFinite(value)) return { value, valueType: "NUMBER" as const };
      }
      throw new Error("IN lists accept quoted text or finite numeric literals only.");
    });
    return { column, operator: inMatch[2] ? "NOT IN" : "IN", values };
  }
  const betweenMatch = source.match(/^([\\w\\s."\x60\\[\\]-]+?)\\s+(NOT\\s+)?BETWEEN\\s+('(?:''|[^'])*'|"(?:[^"]|"")*"|-?\\d+(?:\\.\\d+)?)\\s+AND\\s+('(?:''|[^'])*'|"(?:[^"]|"")*"|-?\\d+(?:\\.\\d+)?)$/i);
  if (betweenMatch) {
    const column = resolveColumn(betweenMatch[1].trim(), columns);
    const parseBound = (item: string) => {
      const single = item.match(/^'((?:''|[^'])*)'$/);
      const double = item.match(/^"((?:""|[^"])*)"$/);
      if (single) return { value: single[1].replace(/''/g, "'"), valueType: "STRING" as const };
      if (double) return { value: double[1].replace(/""/g, '"'), valueType: "STRING" as const };
      const value = Number(item);
      if (Number.isFinite(value)) return { value, valueType: "NUMBER" as const };
      throw new Error("BETWEEN bounds must be quoted text or finite numeric literals.");
    };
    return { column, operator: betweenMatch[2] ? "NOT BETWEEN" : "BETWEEN", values: [parseBound(betweenMatch[3]), parseBound(betweenMatch[4])] };
  }
  const nullMatch = source.match(/^([\w\s."`\[\]-]+?)\s+IS\s+(NOT\s+)?NULL$/i);
  if (nullMatch) {
    const column = resolveColumn(nullMatch[1].trim(), columns);
    return { column, operator: nullMatch[2] ? "IS NOT NULL" : "IS NULL" };
  }
  const match = source.match(/^([\w\s."`\[\]-]+?)\s*(>=|<=|<>|!=|=|>|<|LIKE)\s*(?:'((?:''|[^'])*)'|("(?:[^"]|"")*")|(-?\d+(?:\.\d+)?))$/i);
  if (!match) throw new Error("Unsupported WHERE condition: " + source);
  const column = resolveColumn(match[1].trim(), columns);
  const value = match[3] !== undefined ? match[3].replace(/''/g, "'") : match[4] !== undefined ? match[4].slice(1,-1).replace(/""/g,'"') : Number(match[5]);
  return { column, operator: match[2].toUpperCase(), value, valueType: match[3] !== undefined || match[4] !== undefined ? "STRING" : "NUMBER" };
}
function compareCondition(row: QueryRow, condition: Condition): boolean {
  const raw = row[condition.column];
  if (condition.operator === "IN" || condition.operator === "NOT IN") {
    if (raw === null || raw === undefined) return false;
    const matched = (condition.values || []).some(candidate => compareCondition(row, { column: condition.column, operator: "=", value: candidate.value, valueType: candidate.valueType }));
    return condition.operator === "IN" ? matched : !matched;
  }
  if (condition.operator === "BETWEEN" || condition.operator === "NOT BETWEEN") {
    if (raw === null || raw === undefined) return false;
    const bounds = condition.values || [];
    const within = bounds.length === 2 &&
      compareCondition(row, { column: condition.column, operator: ">=", value: bounds[0].value, valueType: bounds[0].valueType }) &&
      compareCondition(row, { column: condition.column, operator: "<=", value: bounds[1].value, valueType: bounds[1].valueType });
    return condition.operator === "BETWEEN" ? within : !within;
  }
  if (condition.operator === "IS NULL") return raw === null || raw === undefined;
  if (condition.operator === "IS NOT NULL") return raw !== null && raw !== undefined;
  const left = raw === null || raw === undefined ? "" : raw;
  const right = condition.value ?? "";
  const ln = Number(left), rn = Number(right);
  const numeric = condition.valueType === "NUMBER" && String(left).trim() !== "" && String(right).trim() !== "" && Number.isFinite(ln) && Number.isFinite(rn);
  const a: string | number = numeric ? ln : String(left).toLowerCase();
  const b: string | number = numeric ? rn : String(right).toLowerCase();
  switch (condition.operator) {
    case "=": return a === b;
    case "!=": case "<>": return a !== b;
    case ">": return a > b;
    case "<": return a < b;
    case ">=": return a >= b;
    case "<=": return a <= b;
    case "LIKE": {
      const pattern = String(right).replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*").replace(/_/g, ".");
      return new RegExp("^" + pattern + "$", "i").test(String(left));
    }
    default: return false;
  }
}
function parseProjection(source: string, columns: string[]) {
  return source.split(",").map(part => {
    const item = part.trim();
    if (item === "*") return { kind: "all" as const };
    const agg = item.match(/^(COUNT|SUM|AVG|MIN|MAX)\s*\(\s*(DISTINCT\s+)?(\*|[\w."`\[\]-]+)\s*\)(?:\s+AS\s+([\w-]+))?$/i);
    if (agg) {
      const fn = agg[1].toUpperCase(), distinct = !!agg[2], rawColumn = cleanIdentifier(agg[3]);
      if (distinct && (fn !== "COUNT" || rawColumn === "*")) throw new Error("DISTINCT is supported only with COUNT(column).");
      const column = rawColumn === "*" ? "*" : resolveColumn(rawColumn, columns);
      const defaultAlias = fn.toLowerCase() + (distinct ? "_distinct_" : (column === "*" ? "" : "_")) + (column === "*" ? "" : column);
      return { kind: "aggregate" as const, fn, column, distinct, alias: agg[4] || defaultAlias };
    }
    const col = item.match(/^([\w."`\[\]-]+)(?:\s+AS\s+([\w-]+))?$/i);
    if (!col) throw new Error("Unsupported SELECT expression: " + item);
    const rawColumn = cleanIdentifier(col[1]);
    const column = resolveColumn(rawColumn, columns);
    return { kind: "column" as const, column, alias: col[2] || rawColumn };
  });
}
function parseHavingCondition(source: string, projections: ReturnType<typeof parseProjection>): Condition {
  const match = source.match(/^(.+?)\s*(>=|<=|<>|!=|=|>|<)\s*(?:'((?:''|[^'])*)'|("(?:[^"]|"")*")|(-?\d+(?:\.\d+)?))$/i);
  if (!match) throw new Error("Unsupported HAVING condition: " + source);
  const expression = match[1].trim().replace(/\s+/g, "").toLowerCase();
  const projection = projections.find(p => p.kind === "aggregate" && (
    p.alias.toLowerCase() === expression ||
    ((p.fn + "(" + (p.distinct ? "distinct " : "") + p.column + ")").replace(/\s+/g, "").toLowerCase() === expression)
  ));
  if (!projection || projection.kind !== "aggregate") throw new Error("HAVING must reference an aggregate expression or its SELECT alias.");
  const value = match[3] !== undefined ? match[3].replace(/''/g, "'") : match[4] !== undefined ? match[4].slice(1,-1).replace(/""/g,'"') : Number(match[5]);
  return { column: projection.alias, operator: match[2], value, valueType: match[3] !== undefined || match[4] !== undefined ? "STRING" : "NUMBER" };
}
function aggregateValue(fn: string, column: string, rows: QueryRow[], distinct=false) {
  let values = column === "*" ? rows.map(() => 1) : rows.map(row => row[column]).filter(v => fn === "COUNT" ? v !== null && v !== undefined : v !== "" && v !== null && v !== undefined);
  if (distinct) values = [...new Map(values.map(value => [String(value), value])).values()];
  const nums = values.map(Number).filter(Number.isFinite);
  if (fn === "COUNT") return values.length;
  if (fn === "SUM") { const total = nums.reduce((a,b)=>a+b,0); return Number.isFinite(total) ? total : null; }
  if (fn === "AVG") { const total = nums.reduce((a,b)=>a+b,0); return nums.length && Number.isFinite(total) ? total/nums.length : null; }
  if (fn === "MIN" || fn === "MAX") {
    if (!values.length) return null;
    const numeric = values.every(value => String(value).trim() !== "" && Number.isFinite(Number(value)));
    const candidates = numeric ? values.map(Number) : values.map(value => String(value));
    const compare = (a: string | number, b: string | number) => numeric ? Number(a)-Number(b) : String(a).localeCompare(String(b), undefined, { sensitivity: "base" });
    const chosen = candidates.reduce((best,value) => fn === "MIN" ? (compare(value,best)<0?value:best) : (compare(value,best)>0?value:best));
    return chosen;
  }
  return null;
}
export function runDatasetQuery(sql: string, sourceRows: QueryRow[], sourceColumns: string[]) {
  if (typeof sql !== "string" || !sql.trim() || sql.length > 12000) throw new Error("Enter a SQL query up to 12,000 characters.");
  const statement = stripSqlComments(sql).trim().replace(/;\s*$/, "").trim();
  const masked=maskQuotedLiterals(statement);
  if (masked.includes(";") || !/^SELECT\b/i.test(masked)) throw new Error("Only one read-only SELECT statement is allowed.");
  if (/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|ATTACH|DETACH|PRAGMA|VACUUM|INTO|UNION|WITH|RECURSIVE)\b/i.test(masked)) throw new Error("This SQL Studio supports read-only SELECT queries only.");
  const match = statement.match(/^SELECT\s+([\s\S]+?)\s+FROM\s+([\w-]+)(?:\s+WHERE\s+([\s\S]+?))?(?:\s+GROUP\s+BY\s+([\w."`\[\]-]+(?:\s*,\s*[\w."`\[\]-]+)*))?(?:\s+HAVING\s+([\s\S]+?))?(?:\s+ORDER\s+BY\s+([\w."`\[\]-]+(?:\s+(?:ASC|DESC))?(?:\s*,\s*[\w."`\[\]-]+(?:\s+(?:ASC|DESC))?)*))?(?:\s+LIMIT\s+(\d+))?$/i);
  if (!match) throw new Error("Use SELECT columns FROM data with optional WHERE, GROUP BY, HAVING, ORDER BY and LIMIT clauses.");
  if (!["data","dataset","records"].includes(match[2].toLowerCase())) throw new Error("FROM must reference the selected dataset as data.");
  const selectClause=match[1].trim(),distinct=/^DISTINCT\b/i.test(selectClause);
  const projections = parseProjection(distinct?selectClause.replace(/^DISTINCT\s+/i,""):selectClause, sourceColumns);
  const outputAliases=projections.filter(p=>p.kind!=="all").map(p=>p.alias.toLowerCase());
  if(new Set(outputAliases).size!==outputAliases.length)throw new Error("SELECT output aliases must be unique (case-insensitive).");
  if(distinct&&projections.some(p=>p.kind==="aggregate"))throw new Error("DISTINCT aggregate expressions are not supported; use a grouped query.");
  const where = match[3] ? splitLogical(match[3],"OR").map(group=>splitLogical(group,"AND").map(v=>parseCondition(v, sourceColumns))) : [];
  const groupColumns = match[4] ? match[4].split(",").map(v=>resolveColumn(v.trim(), sourceColumns)) : [];
  const having = match[5] ? splitLogical(match[5],"OR").map(group=>splitLogical(group,"AND").map(value=>parseHavingCondition(value,projections))) : [];
  const limit = match[7] ? Number(match[7]) : 100;
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error("LIMIT must be between 1 and 500.");
  const filteredRows = sourceRows.filter(row => !where.length || where.some(group => group.every(condition => compareCondition(row, condition))));
  const matchedRows = filteredRows.length;
  const hasAggregates = projections.some(p => p.kind === "aggregate");
  if (groupColumns.length && !hasAggregates) throw new Error("GROUP BY requires at least one aggregate function.");
  if (hasAggregates && !groupColumns.length && projections.some(p => p.kind === "column" || p.kind === "all")) throw new Error("Select only aggregate expressions, or add a GROUP BY clause.");
  let result: QueryRow[] = [];
  let resultColumns: string[] = [];
  if (groupColumns.length) {
    for (const p of projections) if (p.kind === "column" && !groupColumns.includes(p.column)) throw new Error("Selected column " + p.column + " must appear in GROUP BY.");
    const groups = new Map<string, QueryRow[]>();
    for (const row of filteredRows) {
      const key = JSON.stringify(groupColumns.map(c=>row[c]===undefined?null:row[c]));
      const bucket = groups.get(key) || [];
      bucket.push(row); groups.set(key,bucket);
    }
    result = [...groups.values()].map(group => {
      const output: QueryRow = {};
      for (const p of projections) {
        if (p.kind === "column") output[p.alias] = group[0][p.column] ?? null;
        else if (p.kind === "aggregate") output[p.alias] = aggregateValue(p.fn,p.column,group,p.distinct);
      }
      return output;
    });
    resultColumns = projections.filter(p=>p.kind!=="all").map(p=>p.kind==="column"?p.alias:p.alias);
  } else if (hasAggregates) {
    const aggregate: QueryRow = {};
    for (const p of projections) if (p.kind === "aggregate") aggregate[p.alias] = aggregateValue(p.fn,p.column,filteredRows,p.distinct);
    result = [aggregate]; resultColumns = projections.map(p=>p.kind==="aggregate"?p.alias:"");
  } else if (projections.some(p => p.kind === "all")) {
    resultColumns = sourceColumns;
    result = filteredRows.map(row => Object.fromEntries(sourceColumns.map(c=>[c,row[c]??""])));
  } else {
    resultColumns = projections.map(p => p.kind === "column" ? p.alias : "");
    result = filteredRows.map(row => Object.fromEntries(projections.filter(p=>p.kind==="column").map(p=>[p.alias,row[p.column]??""])));
  }
  if(distinct){
    const seen=new Set<string>();
    result=result.filter(row=>{const key=JSON.stringify(resultColumns.map(column=>row[column]??null));if(seen.has(key))return false;seen.add(key);return true;});
  }
  if(having.length&&!groupColumns.length)throw new Error("HAVING requires a GROUP BY clause.");
  if(having.length)result=result.filter(row=>having.some(group=>group.every(condition=>compareCondition(row,condition))));
  const orderBy = match[6] ? match[6].split(",").map(term => {
    const parsed = term.trim().match(/^([\w."`\[\]-]+)(?:\s+(ASC|DESC))?$/i);
    if (!parsed) throw new Error("Unsupported ORDER BY term: " + term);
    return { column: cleanIdentifier(parsed[1]), direction: parsed[2]?.toUpperCase()==="DESC" ? -1 : 1 };
  }) : [];
  if (orderBy.length) {
    const resolved = orderBy.map(term => {
      const projection = projections.find(p=>p.kind==="column"&&(p.alias.toLowerCase()===term.column.toLowerCase()||p.column.toLowerCase()===term.column.toLowerCase())||p.kind==="aggregate"&&p.alias.toLowerCase()===term.column.toLowerCase());
      const outputKey = resultColumns.find(c=>c.toLowerCase()===term.column.toLowerCase()) || (projection?.kind==="column"||projection?.kind==="aggregate"?projection.alias:"");
      if (!outputKey) throw new Error("Unknown ORDER BY column: " + term.column);
      return { outputKey, direction: term.direction };
    });
    result = result.slice().sort((a,b)=>{
      for (const term of resolved) {
        const av=a[term.outputKey]??"",bv=b[term.outputKey]??"",an=Number(av),bn=Number(bv);
        const cmp=String(av).trim()!==""&&String(bv).trim()!==""&&Number.isFinite(an)&&Number.isFinite(bn)?an-bn:String(av).localeCompare(String(bv));
        if (cmp) return term.direction*cmp;
      }
      return 0;
    });
  }
  const rows = hasAggregates || groupColumns.length ? result.slice(0,limit) : result.slice(0,limit);
  return { columns: resultColumns, rows, rowCount: rows.length, matchedRows, truncated: result.length > limit, engine: "Vyron read-only CSV query engine" };
}



export function runDatasetJoinQuery(sql:string,leftRows:QueryRow[],leftColumns:string[],rightRows:QueryRow[],rightColumns:string[]){
 if(typeof sql!=="string"||!sql.trim()||sql.length>12000)throw new Error("Enter a SQL query up to 12,000 characters.");
 const statement=stripSqlComments(sql).trim().replace(/;\s*$/,"").trim();
 const masked=maskQuotedLiterals(statement);if(masked.includes(";")||!/^SELECT\b/i.test(masked)||/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|ATTACH|DETACH|PRAGMA|VACUUM|INTO|UNION|WITH|RECURSIVE)\b/i.test(masked))throw new Error("Only one read-only SELECT statement is allowed.");
 const match=statement.match(/^SELECT\s+([\s\S]+?)\s+FROM\s+data\s+(?:AS\s+)?([a-zA-Z_]\w*)\s+(INNER|LEFT)\s+JOIN\s+dataset_([a-f0-9]{32})\s+(?:AS\s+)?([a-zA-Z_]\w*)\s+ON\s+([a-zA-Z_]\w*)\.([\w-]+)\s*=\s*([a-zA-Z_]\w*)\.([\w-]+)(?:\s+ORDER\s+BY\s+([a-zA-Z_]\w*\.[\w-]+)(?:\s+(ASC|DESC))?)?(?:\s+LIMIT\s+(\d+))?$/i);
 if(!match)throw new Error("JOIN syntax: SELECT c.name, o.amount FROM data c INNER JOIN dataset_<32-character-id> o ON c.id = o.customer_id LIMIT 100.");
 const [,projection,leftAlias,joinType,token,rightAlias,onAliasA,onColumnA,onAliasB,onColumnB,orderRef,orderDirection,limitRaw]=match;
 if(leftAlias.toLowerCase()===rightAlias.toLowerCase())throw new Error("Use different aliases for the two datasets.");
 const resolve=(alias:string,column:string)=>{const isLeft=alias.toLowerCase()===leftAlias.toLowerCase(),isRight=alias.toLowerCase()===rightAlias.toLowerCase();if(!isLeft&&!isRight)throw new Error("Unknown table alias: "+alias);const cols=isLeft?leftColumns:rightColumns;const actual=cols.find(c=>c.toLowerCase()===column.toLowerCase());if(!actual)throw new Error("Unknown column: "+alias+"."+column);return isLeft?"L":"R";};const canonical=(alias:string,column:string)=>{const cols=alias.toLowerCase()===leftAlias.toLowerCase()?leftColumns:rightColumns;return cols.find(c=>c.toLowerCase()===column.toLowerCase())||column;};
 const aSide=resolve(onAliasA,onColumnA),bSide=resolve(onAliasB,onColumnB);if(aSide===bSide)throw new Error("JOIN must compare one column from each dataset.");
 const leftKey=canonical(leftAlias,aSide==="L"?onColumnA:onColumnB),rightKey=canonical(rightAlias,aSide==="R"?onColumnA:onColumnB);
 const limit=limitRaw?Number(limitRaw):100;if(!Number.isInteger(limit)||limit<1||limit>500)throw new Error("LIMIT must be between 1 and 500.");
 const selections=projection.split(",").map((item:string)=>item.trim()).flatMap((item:string)=>{
  if(item==="*"||item.toLowerCase()===leftAlias.toLowerCase()+".*"||item.toLowerCase()===rightAlias.toLowerCase()+".*"){
   const includeLeft=item==="*"||item.toLowerCase()===leftAlias.toLowerCase()+".*",includeRight=item==="*"||item.toLowerCase()===rightAlias.toLowerCase()+".*";
   return [...(includeLeft?leftColumns.map(column=>({side:"L",column,output:leftAlias+"_"+column})):[]),...(includeRight?rightColumns.map(column=>({side:"R",column,output:rightAlias+"_"+column})):[])];
  }
  const col=item.match(/^([a-zA-Z_]\w*)\.([\w-]+)(?:\s+AS\s+([\w-]+))?$/i);if(!col)throw new Error("JOIN projections must use qualified columns, such as c.customer_name AS customer.");
  const side=resolve(col[1],col[2]);return [{side,column:canonical(col[1],col[2]),output:col[3]||col[1]+"_"+col[2]}];
 });
 if(!selections.length||new Set(selections.map((s:any)=>s.output.toLowerCase())).size!==selections.length)throw new Error("Selected output columns must have unique names.");
 const joinKey=(value:unknown)=>{const key=String(value??"");return key.trim()===""?"":key;};const rightIndex=new Map<string,QueryRow[]>();for(const row of rightRows){const key=joinKey(row[rightKey]);if(key==="")continue;const bucket=rightIndex.get(key)||[];bucket.push(row);rightIndex.set(key,bucket);}
 const joined:QueryRow[]=[];let matchedRows=0;
 for(const left of leftRows){const key=joinKey(left[leftKey]);const matches=key===""?[]:(rightIndex.get(key)||[]);if(matches.length){for(const right of matches){matchedRows++;if(joined.length>=100000)throw new Error("JOIN result exceeds the 100,000-row safety cap. Filter the source datasets or use a more selective key.");joined.push(Object.fromEntries(selections.map((s:any)=>[s.output,(s.side==="L"?left:right)[s.column]??""])));}}else if(joinType.toUpperCase()==="LEFT"){if(joined.length>=100000)throw new Error("JOIN result exceeds the 100,000-row safety cap.");joined.push(Object.fromEntries(selections.map((s:any)=>[s.output,s.side==="L"?(left[s.column]??""):null])));}}
 const columns=selections.map((s:any)=>s.output);
 if(orderRef){const [alias,column]=orderRef.split(".");if(alias.toLowerCase()!==leftAlias.toLowerCase()&&alias.toLowerCase()!==rightAlias.toLowerCase())throw new Error("Unknown table alias in ORDER BY: "+alias);const selected=selections.find((s:any)=>s.side===(alias.toLowerCase()===leftAlias.toLowerCase()?"L":"R")&&s.column===canonical(alias,column));if(!selected)throw new Error("ORDER BY must reference a selected qualified column.");const direction=orderDirection?.toUpperCase()==="DESC"?-1:1;joined.sort((a,b)=>{const av=a[selected.output]??"",bv=b[selected.output]??"",an=Number(av),bn=Number(bv);const cmp=String(av).trim()!==""&&String(bv).trim()!==""&&Number.isFinite(an)&&Number.isFinite(bn)?an-bn:String(av).localeCompare(String(bv));return direction*cmp;});}
 const rows=joined.slice(0,limit);return {columns,rows,rowCount:rows.length,matchedRows,matchedJoinRows:matchedRows,truncated:joined.length>limit,engine:"Vyron read-only CSV JOIN engine",joinType:joinType.toUpperCase(),joinRows:joined.length};
}
