import { t } from './test.js'
import { postgres, options } from './setup.js'

t('Transform undefined', async() => {
  const sql = postgres({ ...options, transform: { undefined: null } })
  return [null, (await sql`select ${ undefined } as x`)[0].x]
})

t('Transform undefined in array', async() => {
  const sql = postgres({ ...options, transform: { undefined: null } })
  return [null, (await sql`select * from (values ${ sql([undefined, undefined]) }) as x(x, y)`)[0].y]
})

t('transform column', async() => {
  const sql = postgres({
    ...options,
    transform: { column: x => x.split('').reverse().join('') }
  })

  await sql`create table test (hello_world int)`
  await sql`insert into test values (1)`
  return ['dlrow_olleh', Object.keys((await sql`select * from test`)[0])[0], await sql`drop table test`]
})

t('column toPascal', async() => {
  const sql = postgres({
    ...options,
    transform: { column: postgres.toPascal }
  })

  await sql`create table test (hello_world int)`
  await sql`insert into test values (1)`
  return ['HelloWorld', Object.keys((await sql`select * from test`)[0])[0], await sql`drop table test`]
})

t('column toCamel', async() => {
  const sql = postgres({
    ...options,
    transform: { column: postgres.toCamel }
  })

  await sql`create table test (hello_world int)`
  await sql`insert into test values (1)`
  return ['helloWorld', Object.keys((await sql`select * from test`)[0])[0], await sql`drop table test`]
})

t('column toKebab', async() => {
  const sql = postgres({
    ...options,
    transform: { column: postgres.toKebab }
  })

  await sql`create table test (hello_world int)`
  await sql`insert into test values (1)`
  return ['hello-world', Object.keys((await sql`select * from test`)[0])[0], await sql`drop table test`]
})

t('Transform nested json in arrays', async() => {
  const sql = postgres({
    ...options,
    transform: postgres.camel
  })
  return ['aBcD', (await sql`select '[{"a_b":1},{"c_d":2}]'::jsonb as x`)[0].x.map(Object.keys).join('')]
})

t('Transform json in json[] and jsonb[] columns with json: true', async() => {
  const sql = postgres({
    ...options,
    transform: { ...postgres.camel, json: true }
  })
  const [x] = await sql`select array['{"a_b":1}'::json] as json, array['{"c_d":2}'::jsonb] as jsonb`
  return ['aB cD', Object.keys(x.json[0]) + ' ' + Object.keys(x.jsonb[0])]
})

t('Keep json keys in json[] and jsonb[] columns without json: true', async() => {
  const sql = postgres({
    ...options,
    transform: postgres.camel
  })
  const [x] = await sql`select array['{"a_b":1}'::json] as json, array['{"c_d":2}'::jsonb] as jsonb`
  return ['a_b c_d', Object.keys(x.json[0]) + ' ' + Object.keys(x.jsonb[0])]
})

t('Transform json keys ending with an underscore', async() => {
  const sql = postgres({
    ...options,
    transform: postgres.camel
  })
  return ['a_,bC_', Object.keys((await sql`select '{"a_":1,"b_c_":2}'::jsonb as x`)[0].x).join()]
})

t('A JSON key renamed to __proto__ stays an own key', async() => {
  const sql = postgres({
    ...options,
    transform: postgres.camel
  })
  const x = (await sql`select '{"bio":"hi","___proto____":{"website":"x"}}'::jsonb as x`)[0].x
  return ['bio,__proto__ true undefined', [Object.keys(x).join(), Object.getPrototypeOf(x) === Object.prototype, typeof x.website].join(' ')]
})

t('Transform deeply nested json object in arrays', async() => {
  const sql = postgres({
    ...options,
    transform: postgres.camel
  })
  return [
    'childObj_deeplyNestedObj_grandchildObj',
    (await sql`
      select '[{"nested_obj": {"child_obj": 2, "deeply_nested_obj": {"grandchild_obj": 3}}}]'::jsonb as x
    `)[0].x.map(x => {
      let result
      for (const key in x)
        result = [...Object.keys(x[key]), ...Object.keys(x[key].deeplyNestedObj)]
      return result
    })[0]
    .join('_')
  ]
})

t('Transform deeply nested json array in arrays', async() => {
  const sql = postgres({
    ...options,
    transform: postgres.camel
  })
  return [
    'childArray_deeplyNestedArray_grandchildArray',
    (await sql`
      select '[{"nested_array": [{"child_array": 2, "deeply_nested_array": [{"grandchild_array":3}]}]}]'::jsonb AS x
    `)[0].x.map((x) => {
      let result
      for (const key in x)
        result = [...Object.keys(x[key][0]), ...Object.keys(x[key][0].deeplyNestedArray[0])]
      return result
    })[0]
    .join('_')
  ]
})

t('Bypass transform for json primitive', async() => {
  const sql = postgres({
    ...options,
    transform: postgres.camel
  })

  const x = (await sql`select 'null'::json as a, 'false'::json as b, '"a"'::json as c, '1'::json as d`)[0]

  return [
    JSON.stringify({ a: null, b: false, c: 'a', d: 1 }),
    JSON.stringify(x)
  ]
})

t('Bypass transform for jsonb primitive', async() => {
  const sql = postgres({
    ...options,
    transform: postgres.camel
  })

  const x = (await sql`select 'null'::jsonb as a, 'false'::jsonb as b, '"a"'::jsonb as c, '1'::jsonb as d`)[0]

  return [
    JSON.stringify({ a: null, b: false, c: 'a', d: 1 }),
    JSON.stringify(x)
  ]
})

t('Transform row', async() => {
  const sql = postgres({
    ...options,
    transform: { row: () => 1 }
  })

  return [1, (await sql`select 'wat'`)[0]]
})

t('Transform row forEach', async() => {
  let result
  const sql = postgres({
    ...options,
    transform: { row: () => 1 }
  })

  await sql`select 1`.forEach(x => result = x)

  return [1, result]
})

t('Transform value', async() => {
  const sql = postgres({
    ...options,
    transform: { value: () => 1 }
  })

  return [1, (await sql`select 'wat' as x`)[0].x]
})

t('Transform columns from', async() => {
  const sql = postgres({
    ...options,
    transform: postgres.fromCamel
  })
  await sql`create table test (a_test int, b_test text)`
  await sql`insert into test ${ sql([{ aTest: 1, bTest: 1 }]) }`
  await sql`update test set ${ sql({ aTest: 2, bTest: 2 }) }`
  return [
    2,
    (await sql`select ${ sql('aTest', 'bTest') } from test`)[0].a_test,
    await sql`drop table test`
  ]
})

t('Transform columns to', async() => {
  const sql = postgres({
    ...options,
    transform: postgres.toCamel
  })
  await sql`create table test (a_test int, b_test text)`
  await sql`insert into test ${ sql([{ a_test: 1, b_test: 1 }]) }`
  await sql`update test set ${ sql({ a_test: 2, b_test: 2 }) }`
  return [
    2,
    (await sql`select a_test, b_test from test`)[0].aTest,
    await sql`drop table test`
  ]
})

t('Transform columns from and to', async() => {
  const sql = postgres({
    ...options,
    transform: postgres.camel
  })
  await sql`create table test (a_test int, b_test text)`
  await sql`insert into test ${ sql([{ aTest: 1, bTest: 1 }]) }`
  await sql`update test set ${ sql({ aTest: 2, bTest: 2 }) }`
  return [
    2,
    (await sql`select ${ sql('aTest', 'bTest') } from test`)[0].aTest,
    await sql`drop table test`
  ]
})

t('Transform columns from and to (legacy)', async() => {
  const sql = postgres({
    ...options,
    transform: {
      column: {
        to: postgres.fromCamel,
        from: postgres.toCamel
      }
    }
  })
  await sql`create table test (a_test int, b_test text)`
  await sql`insert into test ${ sql([{ aTest: 1, bTest: 1 }]) }`
  await sql`update test set ${ sql({ aTest: 2, bTest: 2 }) }`
  return [
    2,
    (await sql`select ${ sql('aTest', 'bTest') } from test`)[0].aTest,
    await sql`drop table test`
  ]
})

t('Insert array with undefined transform', async() => {
  const sql = postgres({ ...options, transform: { undefined: null } })
  await sql`create table test (x int[])`
  await sql`insert into test ${ sql({ x: [1, undefined, 3] }) }`
  return [
    1,
    (await sql`select x from test`)[0].x[0],
    await sql`drop table test`
  ]
})

t('transform.row applies to .values() rows too, as in v3', async() => {
  const sql = postgres({ ...options, transform: { row: { from: row => (row.transformed = true, row) } } })
  const [row] = await sql`select 1 as a`.values()
  return ['1 true', row[0] + ' ' + row.transformed, await sql.end()]
})

async function jsonTable(transform) {
  const raw = postgres({ ...options, max: 1, onnotice: false })
      , sql = postgres({ ...options, max: 1, transform })
  await raw`create table test (id int, home_address jsonb)`
  return { raw, sql, done: async() => (await raw`drop table test`, await sql.end(), await raw.end()) }
}

t('json: true renames the keys of JSON values sent, and a value read matches again', async() => {
  const { raw, sql, done } = await jsonTable({ ...postgres.camel, json: true })
  await sql`insert into test ${ sql({ id: 1, homeAddress: { streetName: 'Main St', past: [{ zipCode: 1 }], note: 'keepThis' } }) }`
  const [{ home_address }] = await raw`select home_address from test`
  const [user] = await sql`select * from test`
  const found = await sql`select id from test where home_address @> ${ sql.json(user.homeAddress) }`
  return [
    '{"note":"keepThis","past":[{"zip_code":1}],"street_name":"Main St"} Main St 1',
    [JSON.stringify(home_address), user.homeAddress.streetName, found.length].join(' '),
    await done()
  ]
})

t('json: true gives a jsonb[] value back as it was sent', async() => {
  const { raw, sql, done } = await jsonTable({ ...postgres.camel, json: true })
  await raw`alter table test add past_homes jsonb[]`
  await sql`insert into test ${ sql({ id: 1, pastHomes: [{ zipCode: 1 }, null, { zipCode: 2 }] }) }`
  const [{ past_homes }] = await raw`select past_homes from test`
  const [{ pastHomes }] = await sql`select past_homes from test`
  return [
    '[{"zip_code":1},null,{"zip_code":2}] [{"zipCode":1},null,{"zipCode":2}]',
    JSON.stringify(past_homes) + ' ' + JSON.stringify(pastHomes),
    await done()
  ]
})

t('JSON values are sent as they are without json: true', async() => {
  const { raw, sql, done } = await jsonTable(postgres.camel)
  await sql`insert into test ${ sql({ id: 1, homeAddress: { streetName: 'Main St' } }) }`
  const [{ home_address }] = await raw`select home_address from test`
  return ['{"streetName":"Main St"}', JSON.stringify(home_address), await done()]
})

t('json: false leaves JSON values as they are both ways', async() => {
  const { sql, done } = await jsonTable({ ...postgres.camel, json: false })
  await sql`insert into test ${ sql({ id: 1, homeAddress: { street_name: 'Main St', zipCode: 1 } }) }`
  const [user] = await sql`select * from test`
  const found = await sql`select id from test where home_address @> ${ sql.json(user.homeAddress) }`
  return ['{"zipCode":1,"street_name":"Main St"} 1', JSON.stringify(user.homeAddress) + ' ' + found.length, await done()]
})

t('json: false keeps a value transform of your own', async() => {
  const { sql, done } = await jsonTable({ value: { from: x => typeof x === 'number' ? x + 1 : x }, json: false })
  await sql`insert into test values (1, ${ sql.json({ a_b: 1 }) })`
  const [{ id, home_address }] = await sql`select * from test`
  return ['2 {"a_b":1}', id + ' ' + JSON.stringify(home_address), await done()]
})


t('transform(false) gives a query\'s columns, values and rows as the server and its parsers do', async() => {
  const sql = postgres({ ...options, transform: { ...postgres.camel, row: x => ({ row: x }) } })
      , query = () => sql`select 1 as hello_world, '{"snake_key":1}'::jsonb as json_value from generate_series(1, 40)`
      , [before, own, after] = await Promise.all([query(), query().transform(false), query()])
      , show = xs => [Object.keys(xs[39]).join('+'), JSON.stringify(xs[39].row || xs[39]), xs.columns.map(x => x.name).join('+')].join(' ')
  return [
    'row {"helloWorld":1,"jsonValue":{"snakeKey":1}} helloWorld+jsonValue|hello_world+json_value {"hello_world":1,"json_value":{"snake_key":1}} hello_world+json_value|row {"helloWorld":1,"jsonValue":{"snakeKey":1}} helloWorld+jsonValue',
    [before, own, after].map(show).join('|'),
    await sql.end()
  ]
})

t('transform(false) leaves the values a query\'s own parsers give it, in .values() too', async() => {
  const sql = postgres({ ...options, transform: { value: { from: x => 'app:' + x } } })
      , query = () => sql`select 1.5::numeric as n, 'x' as s from generate_series(1, 40)`
      , [own, values, kept, plain] = await Promise.all([
        query().parsers({ 1700: Number }).transform(false),
        query().values().parsers({ 1700: Number }).transform(false),
        query().parsers({ 1700: Number }),
        query()
      ])
  return [
    'number x|number x|app:1.5 app:x|app:1.5 app:x',
    [[typeof own[39].n, own[39].s], [typeof values[39][0], values[39][1]], [kept[39].n, kept[39].s], [plain[39].n, plain[39].s]].map(x => x.join(' ')).join('|'),
    await sql.end()
  ]
})

t('transform(false) works in a transaction and on a reserved connection', async() => {
  const sql = postgres({ ...options, transform: postgres.camel })
      , query = sql => sql`select '{"snake_key":1}'::jsonb as json_value`.transform(false)
      , [begun] = await sql.begin(query)
      , reserved = await sql.reserve()
      , [own] = await query(reserved)
  reserved.release()
  return ['{"json_value":{"snake_key":1}} {"json_value":{"snake_key":1}}', JSON.stringify(begun) + ' ' + JSON.stringify(own), await sql.end()]
})
