// Runs random programs with pg and with src/pg.js, and shrinks the ones that differ.
//   node fuzz.js            for FUZZ_MS (10 seconds)
//   SEED=5 node fuzz.js     only the program of one seed
import { exec } from '../bootstrap.js'
import { drivers, base, show, settle, differences } from './oracle.js'

const seeds = process.env.SEED ? [+process.env.SEED] : null
    , start = +process.env.FROM || Math.floor(Math.random() * 1e9)
    , until = Date.now() + (+process.env.FUZZ_MS || 10000)

function Random(seed) {
  const next = () => {
    seed = seed + 0x6D2B79F5 | 0
    let x = Math.imul(seed ^ seed >>> 15, 1 | seed)
    x = x + Math.imul(x ^ x >>> 7, 61 | x) ^ x
    return ((x ^ x >>> 14) >>> 0) / 4294967296
  }
  const int = (a, b) => a + Math.floor(next() * (b - a + 1))
      , pick = xs => xs[int(0, xs.length - 1)]
      , chance = p => next() < p
      , list = (n, fn) => Array.from({ length: n }, fn)
  return { next, int, pick, chance, list }
}

function Generator({ next, int, pick, chance, list }) {
  const chars = ['a', 'Z', '0', ' ', '"', '\'', '\\', ',', '{', '}', '(', ')', '\n', '\t', 'é', '€', '😀', 'NULL', '$1', ':', ';', '-', '%']
      , text = () => list(int(0, 8), () => pick(chars)).join('')
      , quote = x => 'E\'' + String(x).replace(/\\/g, '\\\\').replace(/'/g, '\'\'') + '\''
      , whole = () => pick([0, 1, -1, int(-100, 100), int(-2147483648, 2147483647)])
      , big = () => (BigInt(int(-2147483648, 2147483647)) * BigInt(int(0, 2147483647))).toString()
      , float = () => pick([0, -0, 0.1, NaN, Infinity, -Infinity, whole() / 7, next() * 10 ** int(-300, 300), next()])
      , bytes = () => Buffer.from(list(int(0, 12), () => int(0, 255)))
      , pad = (x, n = 2) => String(x).padStart(n, '0')
      , day = () => pad(pick([1, 50, 99, 1000, int(1, 9999), int(1900, 2100), int(1970, 2040), 12345]), 4) + '-' + pad(int(1, 12)) + '-' + pad(int(1, 28))
      , clock = () => pad(int(0, 23)) + ':' + pad(int(0, 59)) + ':' + pad(int(0, 59)) + (chance(0.6) ? '.' + pad(int(0, 999999), 6).slice(0, int(1, 6)) : '')
      , bc = () => chance(0.1) ? ' BC' : ''
      , date = () => new Date(pick([0, int(0, 2e9) * 1000 + int(0, 999), int(-6e10, 2e11) * 1000]))
      , json = depth => depth && chance(0.5)
        ? chance(0.5) ? list(int(0, 3), () => json(depth - 1)) : Object.fromEntries(list(int(0, 3), () => [text() || 'k', json(depth - 1)]))
        : pick([null, true, false, whole(), text(), 1.5])
      , interval = () => list(int(1, 4), () => int(-50, 50) + ' ' + pick(['years', 'months', 'days', 'hours', 'minutes', 'seconds', 'milliseconds', 'microseconds'])).join(' ')
      , point = () => '(' + int(-9, 9) / 2 + ',' + int(-9, 9) / 4 + ')'

  // How to write a value of a type in the query, and as a parameter
  const types = {
        text: [text, text], varchar: [text, text], int2: [() => int(-32768, 32767), () => int(-40000, 40000)], int4: [whole, whole], int8: [big, () => BigInt(big())],
        float4: [() => pick([1.5, -0.25, 'NaN', int(-1000, 1000) / 8]), float], float8: [float, float], numeric: [() => big() + '.' + int(0, 999), float],
        bool: [() => chance(0.5), () => chance(0.5)], date: [() => day() + bc(), () => chance(0.5) ? date() : day()],
        timestamp: [() => day() + ' ' + clock() + bc(), date], timestamptz: [() => day() + ' ' + clock() + pick(['', '+00', '-03:30', '+05:45', 'Z']) + bc(), date],
        time: [clock, clock], interval: [interval, interval], json: [() => JSON.stringify(json(3)), () => json(3)], jsonb: [() => JSON.stringify(json(3)), () => json(3)],
        bytea: [() => '\\x' + bytes().toString('hex'), bytes], point: [point, point], circle: [() => '<' + point() + ',' + int(0, 9) / 2 + '>', () => '<(1,2),3>'],
        uuid: [() => 'a0eebc99-9c0b-4ef8-bb6d-' + pad(int(0, 1e9), 12), () => 'a0eebc99-9c0b-4ef8-bb6d-' + pad(int(0, 1e9), 12)],
        inet: [() => '10.0.0.' + int(0, 255), () => '10.0.0.1/' + int(0, 32)], money: [() => int(-1e6, 1e6) / 100, () => int(0, 99)],
        name: [() => 'n' + int(0, 9), () => 'n'], bit: [() => int(0, 1), () => '1'], int4range: [() => '[' + int(0, 5) + ',' + int(6, 9) + ')', () => 'empty']
      }
      , names = Object.keys(types)
      , odd = () => pick([undefined, null, '', 'x', true, 1.5, [], {}, [null], [[1]], new Date(NaN), new Uint8Array([0, 200]), 10n, text(), json(2)])

  function value(name) {
    return chance(0.12) ? odd() : types[name][1]()
  }

  function expression(values) {
    const name = pick(names)
        , [literal] = types[name]
        , array = chance(0.3)
    if (chance(0.08))
      return 'null::' + name

    if (chance(0.5)) {
      values.push(array ? list(int(0, 4), () => chance(0.15) ? null : value(name)) : value(name))
      return '$' + values.length + (chance(0.95) ? '::' + name + (array ? '[]' : '') : '')
    }

    return array
      ? 'array[' + list(int(0, 4), () => chance(0.15) ? 'null' : quote(literal()) + '::' + name).join(', ') + ']::' + name + '[]'
      : quote(literal()) + '::' + name
  }

  function select() {
    const values = []
        , columns = list(int(1, 5), (_, i) => expression(values) + ' as ' + pick(['c' + i, 'c', '"é ' + i + '"']))
        , rows = chance(0.3) ? ' from generate_series(1, ' + pick([0, 1, 2, 30]) + ')' : ''
    return query('select ' + columns.join(', ') + rows, values)
  }

  function query(text, values) {
    const x = { text }
    values.length ? x.values = values : chance(0.3) && (x.values = [])
    chance(0.25) && (x.name = 'q' + int(0, 1e9))
    chance(0.2) && (x.rowMode = 'array')
    chance(0.1) && (x.queryMode = 'extended')
    return x
  }

  function write() {
    return pick([
      () => query('insert into fuzz(a, b) values ($1, $2) returning *', [value('int4'), value('text')]),
      () => query('insert into fuzz(a, b) select i, i::text from generate_series(1, ' + int(0, 4) + ') i', []),
      () => query('update fuzz set b = $1 where a > $2', [value('text'), value('int4')]),
      () => query('delete from fuzz where a = $1 returning b', [value('int4')]),
      () => query('select a, b from fuzz order by id', []),
      () => query('select count(*), sum(a), min(b) from fuzz', [])
    ])()
  }

  function odds() {
    return { text: pick([
      'selec', 'select 1/0', 'select nope', '', ';', '-- x', 'select 1 as a; select 2 as b, 3 as c', 'select 1; selec', 'select 1; select 1/0; select 2',
      'insert into fuzz(id) values (1), (1)', 'begin; select 1 as a; commit', 'select', 'set work_mem = \'2MB\'', 'show work_mem', 'select \'x\'::int',
      'create temp table if not exists tmp(a int)', 'insert into tmp values (1) returning *', 'table fuzz', 'values (1, null), (2, \'x\')'
    ]) }
  }

  function control() {
    return { text: pick(['begin', 'commit', 'rollback', 'savepoint s', 'rollback to s', 'release s', 'begin isolation level serializable']) }
  }

  const one = () => pick([select, select, select, write, write, odds, control])()

  return () => {
    const ops = []
        , on = pick(['client', 'pool', 'pool client'])
        , plain = on === 'pool'
        , make = () => {
          const x = one()
          return plain && /^(begin|commit|rollback|savepoint|release|set|create temp|insert into tmp)/.test(x.text) ? select() : x
        }
    let last = null
    for (let n = int(1, 8); n--;) {
      const again = last && last.name && chance(0.6)
      last = again ? { ...last, values: last.values && last.values.map(x => chance(0.7) ? x : null) } : make()
      ops.push(chance(0.25) ? { together: [last, ...list(int(1, 5), make)] } : { together: [last] })
    }
    return { on, options: { pipeline: chance(0.5), max: plain ? 1 : int(1, 3) }, prepare: chance(0.4), ops }
  }
}

async function run(driver, { on, options, prepare, ops }) {
  const x = new driver[on === 'client' ? 'Client' : 'Pool']({ ...base, ...options, ...(driver === drivers.compat ? { prepare } : {}) })
      , out = []
  x.on('error', () => {})
  on === 'client' && await x.connect()
  try {
    await x.query('truncate fuzz restart identity')
    const target = on === 'pool client' ? await x.connect() : x
    for (const { together } of ops)
      out.push(await Promise.all(together.map(q => settle(target.query(q)))))
    target === x || target.release(true)
  } finally {
    await x.end()
  }
  return out
}

async function compare(program) {
  // One after the other, they use the same table
  const a = await run(drivers.pg, program)
      , b = await run(drivers.compat, program)
  return differences(aborted(a), aborted(b))
}

// In a failed transaction the server may name the statement it could not prepare before, instead of the transaction
function aborted(xs) {
  return xs.map(ys => ys.map(y => y.error && ['25P02', '26000'].includes(y.error.code) ? 'aborted' : y))
}

async function shrink(program, found) {
  for (let changed = true; changed;) {
    changed = false
    for (const x of smaller(program)) {
      const xs = x.ops.length ? await compare(x) : []
      if (xs.length) {
        program = x
        found = xs
        changed = true
        break
      }
    }
  }
  return { program, found }
}

function smaller(program) {
  return [
    ...program.ops.map((_, i) => ({ ...program, ops: program.ops.filter((_, j) => i !== j) })),
    ...program.ops.flatMap((op, i) => op.together.length > 1
      ? op.together.map((_, k) => ({ ...program, ops: program.ops.map((x, j) => i === j ? { together: x.together.filter((_, l) => l !== k) } : x) }))
      : []),
    ...(program.prepare ? [{ ...program, prepare: false }] : []),
    ...(program.options.pipeline ? [{ ...program, options: { ...program.options, pipeline: false } }] : [])
  ]
}

exec('psql', ['-c', 'grant all on schema public to public', 'postgres_js_test'])
exec('psql', ['-c', 'drop table if exists fuzz; create table fuzz(id int generated by default as identity primary key, a int, b text); alter table fuzz owner to postgres_js_test', 'postgres_js_test'])

let count = 0
  , failed = 0

for (let i = 0; seeds ? i < seeds.length : Date.now() < until && failed < 8; i++) {
  const seed = seeds ? seeds[i] : start + i
      , program = Generator(Random(seed))()
      , found = await compare(program)

  count++
  if (found.length) {
    failed++
    const x = await shrink(program, found)
    console.log('\nSEED=' + seed, show(x.program), '\n  ' + x.found.slice(0, 6).join('\n  '))
  }
}

console.log((failed ? '⛔️ ' + failed + ' of ' : '🎉 ') + count + ' programs' + (failed ? ' differ' : ' give the same') + ', from seed ' + start)
process.exitCode = failed ? 1 : 0
