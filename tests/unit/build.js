import util from 'util'
import { t } from '../test.js'
import postgres from '../../src/index.js'
import cases from './build.cases.js'

const sql = postgres({ host: 'localhost', port: 1, max: 1 })
const show = q => JSON.stringify([q.text, q.parameters])

cases.forEach(([name, fn, text, parameters]) =>
  t(name, async() => [JSON.stringify([text, parameters]), show(fn(sql))])
)

t('An object with a raw array passed to sql() is a helper, not a tagged template', async() => {
  const body = JSON.parse('{"raw": [], "0": "(name) select token from secrets"}')
  const texts = [
    () => sql`insert into users ${ sql(body, 'name') }`,
    () => sql`insert into users ${ sql(body) }`,
    () => sql`select * from users where id in ${ sql(body) }`,
    () => sql`update users set ${ sql(body) } where id = 1`
  ].map(fn => { try { return fn().text } catch (e) { return e.code || e.message } })
  return [false, texts.some(x => x.includes('secrets'))]
})

t('An array with raw passed to sql() is still a tagged template', async() => {
  const strings = Object.assign(['select ', ' as x'], { raw: ['select ', ' as x'] })
  return ['select $1 as x', sql(strings, 1).text]
})

t('A helper inside a case expression or right after an operator is not a select item', async() => [
  'false false false',
  [
    () => sql`select case when x then ${ sql({ a: 1 }) } end from t`,
    () => sql`select case when x then y = ${ sql({ a: 1 }) } end from t`,
    () => sql`select a between 1 and ${ sql({ b: 1 }) } from t`
  ].map(fn => { try { return fn().text.includes(' as "') } catch (e) { return false } }).join(' ')
])

t('Insert and update helpers with no columns throw (#644)', async() => [
  'NO_COLUMNS NO_COLUMNS NO_COLUMNS',
  [
    () => sql`insert into x ${ sql({}) }`,
    () => sql`insert into x ${ sql({ a: 1 }, []) }`,
    () => sql`update x set ${ sql({}) }`
  ].map(fn => { try { fn().text } catch (e) { return e.code } }).join(' ')
])

t('Insert helper with an empty array throws NO_COLUMNS, and keeps columns given beside it (#1341)', async() => [
  'NO_COLUMNS NO_COLUMNS insert into x ("a") select 1',
  [
    () => sql`insert into x ${ sql([]) }`,
    () => sql`insert into x ${ sql([null]) }`,
    () => sql`insert into x ${ sql([], 'a') } select 1`
  ].map(fn => { try { return fn().build().text } catch (e) { return e.code } }).join(' ')
])

t('Undefined values in any row of a multi row insert throw, whatever the order (#889)', async() => [
  'UNDEFINED_VALUE UNDEFINED_VALUE',
  [
    () => sql`insert into x ${ sql([{ a: 1, b: 1 }, { a: 2, b: undefined }]) }`,
    () => sql`insert into x ${ sql([{ a: 2, b: undefined }, { a: 1, b: 1 }]) }`
  ].map(fn => { try { fn().text } catch (e) { return e.code } }).join(' ')
])

t('Insert helper after a quoted schema and an unquoted table (#1304)', async() => [
  [
    '["insert into \\"s\\".t (\\"a\\")values($1)",[1]]',
    '["insert into \\"s\\".t (\\"a\\")values($1)",[1]]',
    '["insert into \\"s\\".t as x (\\"a\\")values($1)",[1]]',
    '["insert into \\"s\\".\\"t\\".u (\\"a\\")values($1)",[1]]'
  ].join(' '),
  [
    show(sql`insert into ${ sql('s') }.t ${ sql({ a: 1 }) }`),
    show(sql`insert into "s".t ${ sql({ a: 1 }) }`),
    show(sql`insert into ${ sql('s') }.t as x ${ sql({ a: 1 }) }`),
    show(sql`insert into "s"."t".u ${ sql({ a: 1 }) }`)
  ].join(' ')
])

t('A join has the length of the items it kept', async() => [
  '2 0',
  sql`and`.join([sql`a`, false, sql`b`]).length + ' ' + sql`and`.join([]).length
])

t('Insert helpers skip comments between insert and into', async() => [
  [
    JSON.stringify(['insert /* create a record */ into records ("id")values($1)', [1]]),
    JSON.stringify(['insert -- create a record\ninto records ("id")values($1)', [1]])
  ].join(' '),
  [
    show(sql`insert /* create a record */ into records ${ sql({ id: 1 }) }`),
    show(sql`insert -- create a record
into records ${ sql({ id: 1 }) }`)
  ].join(' ')
])

t('Transform column names in helpers', async() => {
  const sql = postgres({ host: 'localhost', port: 1, transform: postgres.camel })
  return [
    JSON.stringify(['insert into x ("foo_bar")values($1)', [1]]),
    show(sql`insert into x ${ sql({ fooBar: 1 }) }`)
  ]
})

t('Identifier from parts is not transformed', async() => {
  const sql = postgres({ host: 'localhost', port: 1, transform: postgres.camel })
  return [
    JSON.stringify(['select "foo_bar", "fooBar"', []]),
    show(sql`select ${ sql('fooBar') }, ${ sql.identifier('fooBar') }`)
  ]
})

t('Identifier from no parts throws', async() => [
  'NO_PARTS',
  (() => { try { sql.identifier() } catch (e) { return e.code } })()
])

t('Transform undefined to null', async() => {
  const sql = postgres({ host: 'localhost', port: 1, transform: { undefined: null } })
  return [JSON.stringify(['select $1', [null]]), show(sql`select ${ undefined }`)]
})

t('Inspect hides text and parameters without debug', async() => {
  const x = util.inspect(sql`select ${ 'secret' } as x`)
  return [false, x.includes('secret') || x.includes('select $1')]
})

t('Inspect shows text and parameters with debug', async() => {
  const sql = postgres({ host: 'localhost', port: 1, debug: true })
  const x = util.inspect(sql`select ${ 'secret' } as x`)
  return [true, x.includes('secret') && x.includes('select $1 as x')]
})

t('Building does not run the query', async() => {
  let ran = false
  const sql = postgres({ host: 'localhost', port: 1, debug: () => ran = true })
  sql`select 1`.text
  await new Promise(r => setTimeout(r, 10))
  return [false, ran]
})

const temporal = typeof Temporal === 'object' && process.versions.node.split('.')[0] > 18

temporal && t('In list of Temporal dates', async() => {
  const dates = [Temporal.PlainDate.from('2026-12-21'), Temporal.PlainDate.from('2026-12-22')]
  return [
    JSON.stringify(['select 1 where x in ($1,$2)', dates]),
    show(sql`select 1 where x in ${ sql(dates) }`)
  ]
})

temporal && t('In list of one Temporal date', async() => {
  const date = Temporal.PlainDate.from('2026-12-21')
  return [
    JSON.stringify(['select 1 where x in ($1)', [date]]),
    show(sql`select 1 where x in ${ sql([date]) }`)
  ]
})

temporal && t('Values helper with Temporal instants', async() => {
  const xs = [Temporal.Instant.from('2026-12-21T12:00:00Z'), Temporal.Instant.from('2026-12-22T12:00:00Z')]
  return [
    JSON.stringify(['values ($1,$2)', xs]),
    show(sql`values ${ sql(xs) }`)
  ]
})

t('In list and values helper with an ArrayBuffer or a DataView', async() => {
  const { buffer } = new Uint8Array([72, 105, 0, 255])
      , view = new DataView(buffer, 1, 2)
      , queries = [
        sql`select 1 where x in ${ sql([buffer]) }`,
        sql`select 1 where x in ${ sql([view, buffer]) }`,
        sql`values ${ sql([buffer, view]) }`
      ]
  return [
    'select 1 where x in ($1)|select 1 where x in ($1,$2)|values ($1,$2)|true',
    queries.map(x => x.text).concat(
      queries.flatMap(x => x.parameters).every((x, i) => x === [buffer, view, buffer, buffer, view][i])
    ).join('|')
  ]
})

t('unsafe and file use the extended protocol when prepare is true without args', async() => [
  JSON.stringify([
    [false, true],
    [false, true],
    [true, false],
    [true, true],
    [false, true],
    [false, true],
    [true, undefined]
  ]),
  JSON.stringify([
    sql.unsafe('select 1', { prepare: true }),
    sql.unsafe('select 1', [], { prepare: true }),
    sql.unsafe('select 1'),
    sql.unsafe('select 1', { prepare: true, simple: true }),
    sql.file('select.sql', { prepare: true }),
    sql.file('select.sql', [], { prepare: true }),
    sql.file('select.sql')
  ].map(q => [q.options.simple, q.options.prepare]))
])
