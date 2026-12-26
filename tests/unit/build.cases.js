const d1 = new Date('2020-01-01T00:00:00Z')
const d2 = new Date('2021-01-01T00:00:00Z')

export default [
  ['Parameters are numbered', sql => sql`select ${ 1 }, ${ 'a' }`, 'select $1, $2', [1, 'a']],
  ['No parameters', sql => sql`select 1`, 'select 1', []],
  ['Fragment', sql => sql`select ${ 1 } ${ sql`where x = ${ 2 }` }`, 'select $1 where x = $2', [1, 2]],
  [
    'Nested fragments keep parameter order',
    sql => sql`select ${ 1 } ${ sql`where ${ sql`x = ${ 2 }` } and y = ${ 3 }` }`,
    'select $1 where x = $2 and y = $3', [1, 2, 3]
  ],
  ['Array of fragments', sql => sql`select 1 ${ [sql`, ${ 2 }`, sql`, 3`] }`, 'select 1  , $1 , 3', [2]],
  ['Unsafe fragment', sql => sql`select ${ sql.unsafe('1 as x') }`, 'select 1 as x', []],
  ['Unsafe with parameters', sql => sql.unsafe('select $1', [1]), 'select $1', [1]],
  ['Identifier', sql => sql`select 1 as ${ sql('a') }`, 'select 1 as "a"', []],
  ['Identifier with schema and quote', sql => sql`select * from ${ sql('s.t"x') }`, 'select * from "s"."t""x"', []],
  ['Identifier from parts keeps their dots (#1292)', sql => sql`select * from ${ sql.identifier('s.x', 't"y') }`, 'select * from "s.x"."t""y"', []],
  ['Select columns', sql => sql`select ${ sql(['a', 'b']) } from x`, 'select "a","b" from x', []],
  ['Select object', sql => sql`select ${ sql({ a: 1, b: sql`now()` }) }`, 'select $1 as "a",now() as "b"', [1]],
  ['Insert object', sql => sql`insert into x ${ sql({ a: 1, b: 'b' }) }`, 'insert into x ("a","b")values($1,$2)', [1, 'b']],
  ['Insert array of objects', sql => sql`insert into x ${ sql([{ a: 1 }, { a: 2 }]) }`, 'insert into x ("a")values($1),($2)', [1, 2]],
  ['Insert picked columns', sql => sql`insert into x ${ sql({ a: 1, b: 2 }, 'b') }`, 'insert into x ("b")values($1)', [2]],
  [
    'Insert into a table with a non-ASCII name',
    sql => sql`insert into şema.müşteri ${ sql({ a: 1 }) }`,
    'insert into şema.müşteri ("a")values($1)', [1]
  ],
  [
    'Update object after is distinct from',
    sql => sql`update x set c = a is not distinct from b, ${ sql({ d: 1 }) }`,
    'update x set c = a is not distinct from b, "d"=$1', [1]
  ],
  [
    'Update object after with time zone',
    sql => sql`update x set c = ${ 'now' }::timestamp with time zone, ${ sql({ d: 1 }) }`,
    'update x set c = $1::timestamp with time zone, "d"=$2', ['now', 1]
  ],
  [
    'Select object after similar to',
    sql => sql`select a similar to 'b%' as c, ${ sql({ d: 1 }) }`,
    'select a similar to \'b%\' as c, $1 as "d"', [1]
  ],
  [
    'Select object after within group',
    sql => sql`select percentile_cont(0.5) within group (order by a) as c, ${ sql({ d: 1 }) } from x`,
    'select percentile_cont(0.5) within group (order by a) as c, $1 as "d" from x', [1]
  ],
  [
    'Update object after an escape string with an escaped quote',
    sql => sql`update x set c = E'it\\'s', ${ sql({ d: 1 }) }`,
    'update x set c = E\'it\\\'s\', "d"=$1', [1]
  ],
  [
    'Select object after an escape string with an escaped quote',
    sql => sql`select e'it\\'s' as c, ${ sql({ d: 1 }) }`,
    'select e\'it\\\'s\' as c, $1 as "d"', [1]
  ],
  [
    'Update object after a dollar quoted string with a quote',
    sql => sql`update x set c = $$it's$$, ${ sql({ d: 1 }) }`,
    'update x set c = $$it\'s$$, "d"=$1', [1]
  ],
  [
    'Select object after a tagged dollar quoted string',
    sql => sql`select $f$it's $$ $f$ as c, ${ sql({ d: 1 }) }`,
    'select $f$it\'s $$ $f$ as c, $1 as "d"', [1]
  ],
  [
    'Select object after a string ending in a backslash',
    sql => sql`select 'a\\' as c, ${ sql({ d: 1 }) }`,
    'select \'a\\\' as c, $1 as "d"', [1]
  ],
  [
    'Update object after an escape string holding $$',
    sql => sql`update x set c = E'a$$b\\'c', ${ sql({ d: 1 }) }`,
    'update x set c = E\'a$$b\\\'c\', "d"=$1', [1]
  ],
  [
    'Update object after a dollar quoted string holding E\'',
    sql => sql`update x set c = $$E'x$$, ${ sql({ d: 1 }) }`,
    'update x set c = $$E\'x$$, "d"=$1', [1]
  ],
  [
    'Update object after nested dollar quote tags',
    sql => sql`update x set c = $a$ $b$ ' $b$ $a$, ${ sql({ d: 1 }) }`,
    'update x set c = $a$ $b$ \' $b$ $a$, "d"=$1', [1]
  ],
  [
    'Update object after a parameter and a dollar quoted quote',
    sql => sql`update x set c = ${ 'v' } || $$'$$, ${ sql({ d: 1 }) }`,
    'update x set c = $1 || $$\'$$, "d"=$2', ['v', 1]
  ],
  [
    'Insert object in merge',
    sql => sql`merge into x using y on x.id = y.id when not matched then insert ${ sql({ a: 1 }) }`,
    'merge into x using y on x.id = y.id when not matched then insert ("a")values($1)', [1]
  ],
  [
    'Update and insert objects in merge',
    sql => sql`merge into x using y on x.id = y.id when matched then update set ${ sql({ a: 1 }) } when not matched then insert ${ sql({ a: 2 }) }`,
    'merge into x using y on x.id = y.id when matched then update set "a"=$1 when not matched then insert ("a")values($2)', [1, 2]
  ],
  ['Update object', sql => sql`update x set ${ sql({ a: 1, b: 2 }) } where id = ${ 3 }`, 'update x set "a"=$1,"b"=$2 where id = $3', [1, 2, 3]],
  ['Update picked columns', sql => sql`update x set ${ sql({ a: 1, b: 2 }, ['a']) }`, 'update x set "a"=$1', [1]],
  ['In list', sql => sql`select 1 where x in ${ sql([1, 2]) }`, 'select 1 where x in ($1,$2)', [1, 2]],
  ['In empty list', sql => sql`select 1 where x in ${ sql([]) }`, 'select 1 where x in (null)', []],
  ['In list of dates', sql => sql`select 1 where x in ${ sql([d1, d2]) }`, 'select 1 where x in ($1,$2)', [d1, d2]],
  ['In list of one date', sql => sql`select 1 where x in ${ sql([d1]) }`, 'select 1 where x in ($1)', [d1]],
  ['In list of buffers', sql => sql`select 1 where x in ${ sql([Buffer.from('ab')]) }`, 'select 1 where x in ($1)', [Buffer.from('ab')]],
  ['In list of typed parameters', sql => sql`select 1 where x in ${ sql([sql.typed(5, 23)]) }`, 'select 1 where x in ($1)', [5]],
  ['In list of rows', sql => sql`select 1 where (x, y) in ${ sql([[1, 2], [3, 4]]) }`, 'select 1 where (x, y) in ($1,$2),($3,$4)', [1, 2, 3, 4]],
  ['Values rows', sql => sql`select * from (values ${ sql([[1, 'a'], [2, 'b']]) }) v`, 'select * from (values ($1,$2),($3,$4)) v', [1, 'a', 2, 'b']],
  ['Identifiers outside a clause', sql => sql`select * from x order by ${ sql('a', 'b') }`, 'select * from x order by "a","b"', []],
  ['Fragment as identifiers', sql => sql`select * from x order by ${ sql(sql`a desc`) }`, 'select * from x order by a desc', []],
  ['Columns after a parenthesis', sql => sql`select (1) as a, ${ sql(['b']) } from x`, 'select (1) as a, "b" from x', []],
  ['Columns inside a parenthesis', sql => sql`select (a, ${ sql(['b', 'c']) })`, 'select (a, "b","c")', []],
  ['Returning columns', sql => sql`delete from x returning ${ sql(['a', 'b']) }`, 'delete from x returning "a","b"', []],
  ['Json parameter', sql => sql`select ${ sql.json({ a: 1 }) }`, 'select $1', [{ a: 1 }]],
  ['Typed parameter', sql => sql`select ${ sql.typed(1, 23) }`, 'select $1', [1]],

  [
    'Keyword: earlier in( then in',
    sql => sql`select x where x in(select x where x in ${ sql([1, 2]) })`,
    'select x where x in(select x where x in ($1,$2))', [1, 2]
  ],
  [
    'Keyword: in at the end of the string',
    sql => sql`select x where x in (select x where x in${ sql([1, 2]) })`,
    'select x where x in (select x where x in($1,$2))', [1, 2]
  ],
  [
    'Keyword: nested and all spaced',
    sql => sql`select x where x in (select x where x in ${ sql([1, 2]) })`,
    'select x where x in (select x where x in ($1,$2))', [1, 2]
  ],
  ['Keyword: single in followed by (', sql => sql`select x where (x,x) in(${ sql([[1, 1]]) })`, 'select x where (x,x) in(($1,$2))', [1, 1]],
  [
    'Keyword: returning after returning(',
    sql => sql`with a as (insert into t values(2) returning(x)) insert into t values(3) returning ${ sql(['x']) }`,
    'with a as (insert into t values(2) returning(x)) insert into t values(3) returning "x"', []
  ],
  [
    'Keyword: spaced first, then in(, then in',
    sql => sql`select x where x in (select x where x in(select x where x in ${ sql([1, 2]) }))`,
    'select x where x in (select x where x in(select x where x in ($1,$2)))', [1, 2]
  ],
  [
    'Keyword: three occurrences and delimiters',
    sql => sql`select x where x in(select x where x in (select x where x in${ sql([1, 2]) }))`,
    'select x where x in(select x where x in (select x where x in($1,$2)))', [1, 2]
  ],
  [
    'Keyword: case insensitive',
    sql => sql`SELECT x WHERE x IN(SELECT x WHERE x IN ${ sql([1, 2]) })`,
    'SELECT x WHERE x IN(SELECT x WHERE x IN ($1,$2))', [1, 2]
  ],
  [
    'Keyword: earlier keyword in a nested fragment',
    sql => sql`select x where x ${ sql`in(select x where x in ${ sql([1, 2]) })` }`,
    'select x where x in(select x where x in ($1,$2))', [1, 2]
  ],
  [
    'Keyword: newline delimited',
    sql => sql`select x where x\nin(select x where x in ${ sql([1, 2]) })`,
    'select x where x\nin(select x where x in ($1,$2))', [1, 2]
  ],
  [
    'Keyword: identical ( delimiters (control)',
    sql => sql`select x where x in(select x where (x,x) in(${ sql([[1, 1]]) }))`,
    'select x where x in(select x where (x,x) in(($1,$2)))', [1, 1]
  ],
  ['Keyword: empty array', sql => sql`select x where x in(select x where x in ${ sql([]) })`, 'select x where x in(select x where x in (null))', []],
  [
    'Insert with text after',
    sql => sql`insert into x ${ sql({ a: 1 }) } on conflict do nothing`,
    'insert into x ("a")values($1) on conflict do nothing', [1]
  ],
  ['Keyword: no keyword escapes identifiers', sql => sql`select 1 from ${ sql(['a', 'b']) }`, 'select 1 from "a","b"', []],
  [
    'GRANT UPDATE ON a list of tables is identifiers (#1101)',
    sql => sql`grant update on ${ sql(['s.a', 's.b']) } to ${ sql('r') }`,
    'grant update on "s"."a","s"."b" to "r"',
    []
  ],
  ['Update with a table alias (#974)', sql => sql`update foo as f set ${ sql({ bar: sql`now()` }, ['bar']) }`, 'update foo as f set "bar"=now()', []],
  ['Rows in parentheses after in (#820)', sql => sql`select 1 where (a, b) in (${ sql([[1, 2]]) })`, 'select 1 where (a, b) in (($1,$2))', [1, 2]],
  [
    'Insert with a table alias (#774, #517)',
    sql => sql`insert into t as x ${ sql({ a: 1 }) } returning x`,
    'insert into t as x ("a")values($1) returning x',
    [1]
  ],
  [
    'Insert into a schema table with a column list for insert select (#769)',
    sql => sql`insert into "s"."t" ${ sql(['a', 'b']) } select a, b from u`,
    'insert into "s"."t" ("a","b") select a, b from u',
    []
  ],
  [
    'Insert into a quoted schema table with an alias',
    sql => sql`insert into "s"."t" as x ${ sql({ a: 1 }) } returning x`,
    'insert into "s"."t" as x ("a")values($1) returning x',
    [1]
  ],
  [
    'Insert into a quoted schema table with a quoted alias',
    sql => sql`insert into "s"."t" as "x" ${ sql({ a: 1 }) } returning "x"`,
    'insert into "s"."t" as "x" ("a")values($1) returning "x"',
    [1]
  ],
  [
    'Insert into a three-part quoted table with an alias',
    sql => sql`insert into "c"."s"."t" as x ${ sql({ a: 1 }) }`,
    'insert into "c"."s"."t" as x ("a")values($1)',
    [1]
  ],
  [
    'Insert into a schema-qualified quoted table with an alias',
    sql => sql`insert into s."t" as x ${ sql({ a: 1 }) }`,
    'insert into s."t" as x ("a")values($1)',
    [1]
  ],
  [
    'Insert into ONLY table',
    sql => sql`insert into only t ${ sql({ a: 1 }) }`,
    'insert into only t ("a")values($1)',
    [1]
  ],
  [
    'Insert into ONLY quoted schema table with an alias',
    sql => sql`insert into only "s"."t" as x ${ sql({ a: 1 }) }`,
    'insert into only "s"."t" as x ("a")values($1)',
    [1]
  ],
  [
    'Values of objects with picked columns (#1073)',
    sql => sql`select * from (values ${ sql([{ a: 1, b: 2 }, { a: 3, b: 4 }], 'a', 'b') }) as v (a, b)`,
    'select * from (values ($1,$2),($3,$4)) as v (a, b)',
    [1, 2, 3, 4]
  ],
  [
    'Values of objects in a fragment (#1042)',
    sql => sql`merge into t using (${ sql`values ${ sql([{ a: 1 }, { a: 2 }]) }` }) as v (a) on true when matched then do nothing`,
    'merge into t using (values ($1),($2)) as v (a) on true when matched then do nothing',
    [1, 2]
  ],
  ['Columns mixed with fragments (#777)', sql => sql`select ${ sql(['a', sql`b as c`]) } from t`, 'select "a",b as c from t', []],
  [
    'Two values CTEs (#1149)',
    sql => sql`with a(x, y) as (values (${ 1 }, ${ 2 })), b(n) as (values ${ sql([['p'], ['q']]) }) select 1`,
    'with a(x, y) as (values ($1, $2)), b(n) as (values ($3),($4)) select 1',
    [1, 2, 'p', 'q']
  ],
  [
    'Insert select from values in a CTE (#913)',
    sql => sql`with t as (insert into i default values returning id) insert into r (id, l) select id, l from t join (values ${ sql([['en']]) }) v(l)`,
    'with t as (insert into i default values returning id) insert into r (id, l) select id, l from t join (values ($1)) v(l)',
    ['en']
  ],
  [
    'Update set after a where in a CTE uses update',
    sql => sql`with x as (select 1 where y in (1)) update t set ${ sql({ a: 1 }) }`,
    'with x as (select 1 where y in (1)) update t set "a"=$1',
    [1]
  ],
  [
    'Select columns after a quoted literal containing a keyword',
    sql => sql`select 'in values' as q, ${ sql(['a']) } from t`,
    'select \'in values\' as q, "a" from t',
    []
  ],
  ['Named arguments in a function call (#1040)', sql => sql`select f(${ sql({ a: 1, b: 2 }) })`, 'select f("a" => $1,"b" => $2)', [1, 2]],
  ['Named arguments with picked keys', sql => sql`select s.f(${ sql({ a: 1, b: 2 }, 'b') })`, 'select s.f("b" => $1)', [2]],
  ['Named arguments for a quoted function name', sql => sql`select "F"(${ sql({ a: 1 }) })`, 'select "F"("a" => $1)', [1]],
  ['Columns in a function call stay identifiers', sql => sql`select coalesce(${ sql(['a', 'b']) }) from t`, 'select coalesce("a","b") from t', []],
  [
    'Join fragments with a separator, leaving out falsy items (#807)',
    sql => sql`select * from t where ${ sql`and`.join([sql`a = ${ 1 }`, false, null, sql`b = ${ 2 }`, undefined]) }`,
    'select * from t where a = $1 and b = $2',
    [1, 2]
  ],
  ['Join values as parameters', sql => sql`select x where y in (${ sql`,`.join([1, 2, 3]) })`, 'select x where y in ( $1 , $2 , $3 )', [1, 2, 3]],
  ['Join adds no space where there is one', sql => sql`select ${ sql`, `.join([sql`a `, sql`b`]) }from t`, 'select a , b from t', []],
  ['Join of nothing is empty', sql => sql`select 1 ${ sql`and`.join([false]) }`, 'select 1 ', []],
  [
    'Insert helper after a line comment with a keyword in it',
    sql => sql`insert into x -- rows from the import
      ${ sql({ a: 1 }) }`,
    'insert into x -- rows from the import\n      ("a")values($1)',
    [1]
  ],
  [
    'Update helper after a line comment with an apostrophe in it',
    sql => sql`update x set -- the user's name
      ${ sql({ a: 1 }) } where id = 1`,
    'update x set -- the user\'s name\n      "a"=$1 where id = 1',
    [1]
  ],
  [
    'Update helper after a nested block comment with a keyword in it',
    sql => sql`update x set /* where /* from */ is added below */ ${ sql({ a: 1 }) }`,
    'update x set /* where /* from */ is added below */ "a"=$1',
    [1]
  ],
  [
    'Comment markers inside literals and dollar quotes are not comments',
    sql => sql`select '--', $$ /* $$, E'\\' -- ', ${ sql(['a']) } from t`,
    'select \'--\', $$ /* $$, E\'\\\' -- \', "a" from t',
    []
  ],
  ['Join with helpers among the items', sql => sql`select ${ sql`,`.join([sql(['a', 'b']), sql`c`]) } from t`, 'select "a","b" , c from t', []],
  [
    'Update helper after a case expression in the set list',
    sql => sql`update x set c = case when d then 1 else 2 end, ${ sql({ a: 1 }) } where id = ${ 3 }`,
    'update x set c = case when d then 1 else 2 end, "a"=$1 where id = $2',
    [1, 3]
  ],
  [
    'Update helper after boolean expressions in the set list',
    sql => sql`update x set c = d is not null and e between 1 and 2 or f like 'g%', h = exists (select 1), ${ sql({ a: 1 }) }`,
    'update x set c = d is not null and e between 1 and 2 or f like \'g%\', h = exists (select 1), "a"=$1',
    [1]
  ],
  [
    'Select helper after left(), right(), filter and over in the select list',
    sql => sql`select left(a, 1) as b, right(a, 1) as c, count(*) filter (where a) as d, row_number() over (order by a) as e, ${ sql({ f: 1 }) } from t`,
    'select left(a, 1) as b, right(a, 1) as c, count(*) filter (where a) as d, row_number() over (order by a) as e, $1 as "f" from t',
    [1]
  ],
  ['Select helper after an in expression', sql => sql`select a in (1, 2) as b, ${ sql({ c: 1 }) }`, 'select a in (1, 2) as b, $1 as "c"', [1]],
  ['In list after an in comparison and a line comment', sql => sql`select 1 where a in -- ids\n ${ sql([1, 2]) }`, 'select 1 where a in -- ids\n ($1,$2)', [1, 2]],
  ['Left join after a function stays identifiers', sql => sql`select * from t left join ${ sql('u') } on true`, 'select * from t left join "u" on true', []],
  ['Select helper after a column named constructor', sql => sql`select a as constructor, ${ sql({ b: 1 }) } from t`, 'select a as constructor, $1 as "b" from t', [1]]
]
