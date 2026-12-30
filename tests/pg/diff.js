// Runs the same code with pg and with src/pg.js and compares what each one gives
import fs from 'fs'
import net from 'net'
import { spawnSync } from 'child_process'
import { exec } from '../bootstrap.js'
import { t } from '../test.js'
import { drivers, base, settle, attempt, failure, differences } from './oracle.js'

const { pg, compat } = drivers
    , delay = ms => new Promise(r => setTimeout(r, ms))
    , login = { ...base, user: 'postgres_js_test_scram', password: 'postgres_js_test_scram' }
    , [shard, shards] = (process.env.SHARD || '1/1').split('/')
    , cert = process.env.PGTEST_DIR && process.env.PGTEST_DIR + '/5432/server.crt'

process.on('warning', () => {})
t.timeout = 20

let index = 0

function diff(name, fn) {
  if (index++ % shards !== shard - 1)
    return

  t(name, async() => {
    const xs = differences(await fn(pg), await fn(compat))
    if (xs.length)
      throw new Error('\n  ' + xs.slice(0, 15).join('\n  '))
    return [0, xs.length]
  })
}

async function pooled({ Pool }, options, fn) {
  const pool = new Pool({ ...base, ...options })
  try {
    return await fn(pool)
  } finally {
    pool.ending || await pool.end()
  }
}

async function single({ Client }, options, fn) {
  const client = new Client(typeof options === 'string' ? options : { ...base, ...options })
  client.on('error', () => {})
  try {
    await client.connect()
  } catch (e) {
    return failure(e)
  }
  try {
    return await fn(client)
  } finally {
    await client.end()
  }
}

async function environment(env, fn) {
  const before = { ...process.env }
  Object.assign(process.env, env)
  try {
    return await fn()
  } finally {
    Object.keys(env).forEach(k => k in before ? process.env[k] = before[k] : delete process.env[k])
  }
}

const setting = name => client => client.query('select current_setting($1) as x', [name]).then(x => x.rows[0].x)
    , whoami = client => client.query('select current_user as u, current_database() as d').then(x => x.rows[0])

// Values of every built in type, alone and in an array

const samples = {
  bool: ['t', 'f'], bytea: ['\\x00ff5c27', ''], char: ['a'], name: ['foo'], int8: ['9007199254740993', '-1', '0'],
  int2: ['-32768', '7'], int4: ['2147483647', '-1'], regproc: ['now'], text: ['', 'a "b" \\ {c},d', 'NULL', 'é€😀'],
  oid: ['4294967295'], tid: ['(0,1)'], xid: ['5'], cid: ['5'], json: ['{"a": [1, null]}', '"x"', '1', 'null'], xml: ['<a>1</a>'],
  point: ['(1.5,-2)'], lseg: ['[(0,0),(1,1)]'], path: ['((0,0),(1,1))'], box: ['(1,1),(0,0)'], polygon: ['((0,0),(1,1))'],
  line: ['{1,2,3}'], cidr: ['10.0.0.0/8'], float4: ['1.5', 'NaN', 'Infinity'], float8: ['1e300', '-Infinity', '0.1', '-0'],
  circle: ['<(1,2),3.5>'], macaddr8: ['08:00:2b:01:02:03:04:05'], money: ['1234.5'], macaddr: ['08:00:2b:01:02:03'],
  inet: ['127.0.0.1'], bpchar: ['ab '], varchar: ['x'],
  date: ['2024-02-29', '0044-03-15 BC', 'infinity', '-infinity', '0050-01-01', '12024-01-01'],
  time: ['04:05:06.789'], timetz: ['04:05:06+02'],
  timestamp: ['2024-02-03 04:05:06.789', '2024-07-03 04:05:06.123456', 'infinity', '0044-03-15 01:02:03 BC', '0050-01-01 00:00:00'],
  timestamptz: ['2024-02-03 04:05:06.789+00', '1900-01-01 00:00:00+00', '-infinity', '0044-03-15 01:02:03+00 BC', '0050-01-01 00:00:00+00'],
  interval: [
    '1 day', '1 year 2 mons -3 days', '04:05:06.789', '-04:05:06.000001', '0', '1 mon -00:00:01', '100:00:00', '-1 year', '00:00:00.5'
  ],
  bit: ['1'], varbit: ['101'], numeric: ['1.50', 'NaN', '123456789012345678901234567890'], uuid: ['a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'],
  pg_lsn: ['16/B374D848'], tsvector: ['a:1 b:2'], tsquery: ['a & b'], jsonb: ['{"a": {"b": "c"}}', '[]', 'null'], int4range: ['[1,5)'],
  numrange: ['[1.5,2)'], tsrange: ['[2024-01-01,2024-01-02)'], daterange: ['[2024-01-01,2024-01-02)'], int8range: ['[1,5)'],
  regclass: ['pg_class'], regtype: ['integer']
}

Object.entries(samples).forEach(([type, values]) => {
  const literal = x => '\'' + x.replace(/'/g, '\'\'') + '\'::"' + type + '"'
      , text = 'select ' + values.map((x, i) => literal(x) + ' as v' + i).join(', ')
        + ', array[' + values.map(literal).join(', ') + ', null] as list, array[[' + literal(values[0]) + ']] as nested, '
        + 'array[]::"' + type + '"[] as empty, null::"' + type + '" as nothing'

  diff('type ' + type, driver => pooled(driver, { max: 1 }, async pool => [
    await settle(pool.query(text)),
    await settle(pool.query({ text, values: [], queryMode: 'extended' })),
    await settle(pool.query({ name: 'n', text })),
    await settle(pool.query({ name: 'n', text })),
    await settle(pool.query({ name: 'n', text, rowMode: 'array' }))
  ]))
})

diff('type from the database', driver => pooled(driver, { max: 1 }, async pool => {
  await pool.query(`
    drop type if exists mood, pair; drop domain if exists positive;
    create type mood as enum ('sad', 'ok'); create type pair as (a int, b text); create domain positive as int check (value > 0)
  `)
  return settle(pool.query('select $1::mood as a, $2::mood[] as b, row(1, $3)::pair as c, array[row(1, \'x\')::pair] as d, 5::positive as e', ['ok', ['sad', 'ok'], 'y']))
}))

// Every kind of parameter to every kind of type

class Point {
  constructor(x, y) { this.x = x, this.y = y }
  toPostgres(prepare) { return '(' + prepare(this.x) + ',' + this.y + ')' }
}

const values = {
  zero: 0, negative: -7, float: 1.5, big: 1e21, small: 1e-7, nan: NaN, infinity: Infinity, 'minus zero': -0, bigint: 12345678901234567890n,
  empty: '', text: 'a "b" \\ \'c\' {d},e', number: '42', unicode: 'é€😀', nul: 'a\0b', json: '{"a":1}', date: '2024-02-03', true: true, false: false,
  null: null, undefined, now: new Date(2024, 0, 2, 3, 4, 5, 678), summer: new Date(2024, 6, 2, 3, 4), epoch: new Date(0),
  old: new Date(-62e12), bc: new Date(-63e12), future: new Date(253402300800000), invalid: new Date(NaN),
  buffer: Buffer.from([0, 255, 92, 39]), bytes: new Uint8Array([1, 2]), shorts: new Uint16Array([1, 2]), view: new DataView(new ArrayBuffer(2)),
  arraybuffer: new ArrayBuffer(2), list: [1, 2, null, undefined], strings: ['a"b', 'c\\d', 'e,f', '', 'NULL', '{}'], nothing: [],
  nested: [[1, 2], [3, 4]], dates: [new Date(2024, 0, 2)], buffers: [Buffer.from('a\\'), new Uint8Array([0])], objects: [{ a: 1 }, null],
  booleans: [true, false], object: { a: [1, null], b: undefined }, map: new Map([[1, 2]]), custom: new Point(1, 2), customs: [new Point(3, 4)],
  tojson: { toJSON: () => ({ x: 1 }) }, function: function() { return 1 }
}

;[
  'text', 'int4', 'int8', 'float8', 'numeric', 'bool', 'json', 'jsonb', 'timestamp', 'timestamptz', 'date', 'bytea', 'point', 'uuid',
  'int4[]', 'text[]', 'jsonb[]', 'bytea[]', 'timestamptz[]', 'bool[]', 'point[]'
].forEach(type => diff('parameters to ' + type, driver => pooled(driver, { max: 1 }, async pool => {
  const out = {}
  for (const k in values)
    out[k] = await attempt(() => pool.query('select $1::' + type + ' as x', [values[k]]))
  return out
})))

diff('parameters without a type', driver => pooled(driver, {}, async pool => {
  const out = {}
  for (const k in values)
    out[k] = await attempt(() => pool.query('select $1 as x, coalesce($1, null) as y', [values[k]]))
  return out
}))

diff('parseInputDatesAsUTC', async driver => {
  driver.defaults.parseInputDatesAsUTC = true
  try {
    return await pooled(driver, {}, pool => settle(pool.query('select $1::text a, $2::text b, $3::text c', [values.now, values.bc, [values.summer]])))
  } finally {
    driver.defaults.parseInputDatesAsUTC = false
  }
})

// Queries

const queries = {
  select: ['select 1 as a, 2 as a'],
  'no rows': ['select 1 as a where false'],
  'no columns': ['select from generate_series(1, 2)'],
  empty: [''],
  comment: ['-- nothing'],
  semicolon: ['select 1 as a;'],
  'many statements': ['select 1 as a; select 2 as b; create temp table q(a int); insert into q values (1), (2); select'],
  'many statements with parameters': ['select 1; select $1::int', [1]],
  'many statements with an error': ['select 1 as a; selec'],
  insert: ['insert into diff(a) values ($1), ($2)', [1, 2]],
  'insert returning': ['insert into diff(a) values ($1) returning *', [3]],
  update: ['update diff set a = a'],
  'update nothing': ['update diff set a = a where false'],
  delete: ['delete from diff where a = $1', [1]],
  merge: ['merge into diff using (select 1 as a) s on diff.a = s.a when not matched then insert (a) values (s.a)'],
  'create table': ['create table if not exists diff2(a int)'],
  'create table as': ['create table diff3 as select 1 as a'],
  'drop table': ['drop table diff2, diff3'],
  set: ['set work_mem = 4096'],
  show: ['show work_mem'],
  explain: ['explain (costs off) select 1'],
  do: ['do $$ begin perform 1; end $$'],
  'syntax error': ['selec 1'],
  'unknown table': ['select * from nope'],
  'unknown column': ['select nope from diff'],
  unique: ['insert into diff(id) values (1), (1)'],
  'not null': ['insert into diff(id) values (null)'],
  check: ['insert into diff(a) values (-1)'],
  division: ['select 1 / $1::int', [0]],
  raise: ['do $$ begin raise exception using errcode = \'P1234\', message = \'m\', detail = \'d\', hint = \'h\', column = \'c\', datatype = \'t\'; end $$'],
  'in a function': ['select query_to_xml(\'selec\', true, true, \'\')'],
  'too few parameters': ['select $1::int, $2::int', [1]],
  'too many parameters': ['select $1::int', [1, 2]],
  'text of a type': ['select $1', ['x']],
  'values in the object': [{ text: 'select $1::int as x', values: [5] }],
  'values outside of the object': [{ text: 'select $1::int as x', values: [5] }, [6]],
  'array rows': [{ text: 'select 1 as a, 2 as a, null as b', rowMode: 'array' }],
  'array rows of many statements': [{ text: 'select 1 as a; select 2 as b, 3 as b', rowMode: 'array' }],
  extended: [{ text: 'select 1 as a', queryMode: 'extended' }],
  'extended with many statements': [{ text: 'select 1; select 2', queryMode: 'extended' }],
  named: [{ name: 'q', text: 'select $1::int as x', values: [1] }],
  'named again': [{ name: 'q', text: 'select $1::int as x', values: ['2'] }],
  'named with a wrong value': [{ name: 'q', text: 'select $1::int as x', values: ['no'] }],
  'values that are not an array': ['select $1', 'x'],
  'named after an error': [{ name: 'q', text: 'select $1::int as x', values: [3] }],
  'no text': [{ values: [1] }],
  null: [null],
  undefined: [undefined],
  proto: ['select 1 as "__proto__", 2 as constructor'],
  'many columns': ['select ' + Array.from({ length: 1000 }, (_, i) => i + ' as c' + i).join(', ')],
  'large value': ['select repeat($1, 300000) as x', ['é€']],
  'many parameters': ['select ' + Array.from({ length: 2000 }, (_, i) => '$' + (i + 1) + '::int').join(' + ') + ' as x', Array.from({ length: 2000 }, (_, i) => i)]
}

;[
  { max: 1 }, { max: 1, pipeline: true }, { max: 3, pipeline: true }
].forEach(options => diff('queries on a pool with ' + JSON.stringify(options), driver => pooled(driver, options, async pool => {
  await pool.query('drop table if exists diff, diff2, diff3')
  await pool.query('create table diff(id int generated by default as identity primary key, a int constraint positive check (a > 0))')
  const out = {}
  for (const k in queries)
    out[k] = await attempt(() => pool.query(...queries[k]))
  return out
})))

;[false, true].forEach(pipeline => diff('queries on a client with pipeline ' + pipeline, driver => single(driver, { pipeline }, async client => {
  await client.query('drop table if exists diff, diff2, diff3')
  await client.query('create table diff(id int generated by default as identity primary key, a int constraint positive check (a > 0))')
  return Promise.all(Object.values(queries).map(x => attempt(() => client.query(...x))))
})))

diff('a name without its text', driver => single(driver, {}, async client => [
  await settle(client.query({ name: 'q', text: 'select $1::int as x', values: [1] })),
  await settle(client.query({ name: 'q', values: [2] })),
  await client.query({ name: 'nope', values: [2] }).catch(() => 'failed')
]))

diff('a prepared query after its table changed', driver => single(driver, {}, async client => {
  const q = { name: 'alter', text: 'select * from diff' }
  await client.query('drop table if exists diff')
  await client.query('create table diff(a int)')
  const before = await settle(client.query(q))
  await client.query('alter table diff add b text')
  // pg gives the error of the server, the statement is prepared again here
  return [before, driver === pg ? 'known' : (await client.query(q)).fields.length === 2 && 'known']
}))

diff('query_timeout', driver => pooled(driver, { max: 1, query_timeout: 100 }, async pool => [
  await pool.query('select pg_sleep(1)').catch(e => e.message),
  await pool.query({ text: 'select pg_sleep(0.3)', query_timeout: 2000 }).then(x => x.rowCount),
  await settle(pool.query('select 1 as x'))
]))

diff('query_timeout of a query', driver => single(driver, {}, async client => [
  await client.query({ text: 'select pg_sleep(1)', query_timeout: 100 }).catch(e => e.message)
]))

// Type parsers

diff('getTypeParser', async({ types }) => [
  types.getTypeParser(23)('5'), types.getTypeParser(20)('5'), types.getTypeParser(25)('x'), types.getTypeParser(1114, 'text')('2024-01-02 03:04:05'),
  types.getTypeParser(99999)('x'), types.getTypeParser(1007)('{1,2}'), types.builtins
])

diff('setTypeParser', async driver => {
  const before = [20, 1114, 3802].map(x => [x, driver.types.getTypeParser(x)])
  driver.types.setTypeParser(20, x => 'int8:' + x)
  driver.types.setTypeParser(driver.types.builtins.TIMESTAMP, 'text', x => 'timestamp:' + x)
  driver.types.setTypeParser(3802, 'text', x => 'jsonb:' + x)
  try {
    return await pooled(driver, {}, pool => settle(pool.query('select 1::int8 a, array[1::int8] b, now()::timestamp(0) - now()::timestamp(0) c, \'2024-01-01\'::timestamp d, \'{}\'::jsonb e, null::int8 f, 1 g')))
  } finally {
    before.forEach(([oid, fn]) => driver.types.setTypeParser(oid, fn))
  }
})

diff('parseInt8', async driver => {
  driver.defaults.parseInt8 = true
  const x = await pooled(driver, {}, pool => settle(pool.query('select 1::int8 a, array[1::int8] b')))
  driver.defaults.parseInt8 = false
  return [x, await pooled(driver, {}, pool => settle(pool.query('select 1::int8 a, array[1::int8] b')))]
})

;['pool', 'query'].forEach(where => diff('types of the ' + where, driver => {
  const types = { getTypeParser: (oid, format) => oid === 23 ? x => 'int4:' + x : driver.types.getTypeParser(oid, format) }
  return pooled(driver, where === 'pool' ? { types } : {}, pool => settle(pool.query({
    text: 'select $1::int a, 1.5::numeric b, now() > now() c, null::int d', values: [1], ...(where === 'query' ? { types } : {})
  })))
}))

// Options

const url = 'postgres://postgres_js_test_scram:postgres_js_test_scram@localhost:5432/postgres_js_test'

const urls = {
  plain: url,
  escaped: url.replace('scram@', 'scr%61m@'),
  'without a port': url.replace(':5432', ''),
  postgresql: url.replace('postgres:', 'postgresql:'),
  application_name: url + '?application_name=from%20url',
  options: url + '?options=-c%20work_mem%3D1234kB',
  statement_timeout: url + '?statement_timeout=1234',
  'unknown parameter': url + '?schema=public&pgbouncer=true',
  'sslmode disable': url + '?sslmode=disable',
  'ssl 0': url + '?ssl=0',
  'sslmode require': url + '?sslmode=require',
  'sslmode prefer': url + '?sslmode=prefer',
  'sslmode verify-full': url + '?sslmode=verify-full',
  'sslmode no-verify': url + '?sslmode=no-verify',
  'ssl true': url + '?ssl=true',
  'libpq require': url + '?uselibpqcompat=true&sslmode=require',
  'libpq prefer': url + '?uselibpqcompat=true&sslmode=prefer',
  'user and password as parameters': 'postgres://localhost/postgres_js_test?user=postgres_js_test_scram&password=postgres_js_test_scram',
  'host as a parameter': 'postgres://postgres_js_test@/postgres_js_test?host=/tmp',
  'socket path': '/tmp postgres_js_test',
  'socket scheme': 'socket://postgres_js_test@/tmp?db=postgres_js_test',
  'wrong password': url.replace('scram@', 'wrong@'),
  'wrong database': url + '_nope',
  refused: url.replace('5432', '1'),
  ...(cert ? {
    sslrootcert: url + '?sslmode=verify-full&sslrootcert=' + cert,
    'sslrootcert alone': url + '?sslrootcert=' + cert,
    'libpq verify-ca': url + '?uselibpqcompat=true&sslmode=verify-ca&sslrootcert=' + cert
  } : {})
}

const session = async client => ({
  ...await whoami(client),
  app: (await setting('application_name')(client)).replace('postgres.js', ''),
  mem: await setting('work_mem')(client),
  timeout: await setting('statement_timeout')(client),
  ssl: (await client.query('select ssl from pg_stat_ssl where pid = pg_backend_pid()')).rows[0].ssl
})

Object.entries(urls).forEach(([name, connectionString]) => {
  diff('url ' + name, async driver => [
    await single(driver, connectionString, session),
    await pooled(driver, { connectionString }, pool => pool.connect().then(async client => {
      const x = await session(client)
      client.release()
      return x
    }, failure))
  ])
})

const options = {
  'nothing given': {},
  password: login,
  'password from a function': { ...login, password: () => login.password },
  'password from a promise': { ...login, password: async() => login.password },
  'wrong password': { ...login, password: 'x' },
  'wrong user': { user: 'nope' },
  md5: { ...base, user: 'postgres_js_test_md5', password: 'postgres_js_test_md5' },
  'port as text': { port: '5432' },
  socket: { host: '/tmp' },
  enableChannelBinding: { ...login, ssl: { rejectUnauthorized: false }, enableChannelBinding: true },
  'no enableChannelBinding': { ...login, ssl: { rejectUnauthorized: false }, enableChannelBinding: false },
  'ssl false': { ssl: false },
  'ssl true': { ssl: true },
  'ssl without verification': { ssl: { rejectUnauthorized: false } },
  'ssl with a ca': cert && { ssl: { ca: fs.readFileSync(cert, 'utf8') } },
  application_name: { application_name: 'app', fallback_application_name: 'no' },
  fallback_application_name: { fallback_application_name: 'fallback' },
  statement_timeout: { statement_timeout: 4321 },
  options: { options: '-c work_mem=2MB -c statement_timeout=99' },
  keepAlive: { keepAlive: true, keepAliveInitialDelayMillis: 5000 },
  'no keepAlive': { keepAlive: false },
  stream: { stream: () => new net.Socket() },
  'stream with ssl': { stream: () => new net.Socket(), ssl: { rejectUnauthorized: false } },
  'stream to a socket': { host: '/tmp', stream: () => new net.Socket() },
  client_encoding: { client_encoding: 'utf8' },
  'the url wins': { connectionString: url + '?application_name=url', user: 'nope', database: 'nope', port: 1, host: 'nope', application_name: 'option' },
  'the url lacks': { connectionString: 'postgres://localhost', application_name: 'option' }
}

Object.entries(options).filter(([, x]) => x).forEach(([name, x]) => {
  diff('option ' + name, driver => single(driver, x, session))
})

diff('lock_timeout and idle_in_transaction_session_timeout', driver => single(driver, {
  lock_timeout: 1111, idle_in_transaction_session_timeout: 2222
}, async client => [
  await setting('lock_timeout')(client), await setting('idle_in_transaction_session_timeout')(client)
]))

;[
  { PGAPPNAME: 'env' }, { PGOPTIONS: '-c work_mem=3MB' }, { PGHOST: '127.0.0.2' }, { PGPORT: '1' }, { PGUSER: 'nope' }, { PGDATABASE: 'nope' },
  { PGUSER: login.user, PGPASSWORD: login.password }, { PGSSLMODE: 'no-verify' }, { PGSSLMODE: 'require' }, { PGSSLMODE: 'disable' }
].forEach(env => diff('environment ' + JSON.stringify(env), driver => environment(
  { PGHOST: 'localhost', PGPORT: '5432', PGUSER: base.user, PGDATABASE: base.database, ...env },
  () => single(driver, { host: undefined, port: undefined, user: undefined, database: undefined }, session)
)))

diff('defaults', async driver => {
  Object.assign(driver.defaults, { host: 'localhost', user: login.user, password: login.password, database: base.database, application_name: 'default' })
  try {
    return [
      await environment({ PGHOST: '', PGUSER: '' }, () => single(driver, { host: undefined, user: undefined, database: undefined }, session)),
      await single(driver, { user: base.user, application_name: 'given' }, session)
    ]
  } finally {
    Object.assign(driver.defaults, { host: 'localhost', user: undefined, password: undefined, database: undefined, application_name: undefined })
  }
})

// The pool

const counts = x => [x.totalCount, x.idleCount, x.waitingCount]

diff('counts', driver => pooled(driver, { max: 2 }, async pool => {
  const out = [counts(pool)]
      , a = await pool.connect()
  out.push(counts(pool))
  const b = await pool.connect()
      , c = pool.connect()
  await delay(20)
  out.push(counts(pool))
  a.release()
  const d = await c
  out.push(counts(pool), d === a)
  b.release()
  d.release()
  out.push(counts(pool))
  return out
}))

diff('poolSize', driver => pooled(driver, { poolSize: 1 }, async pool => {
  const a = await pool.connect()
      , b = pool.connect()
  await delay(50)
  const x = counts(pool)
  a.release()
  ;(await b).release()
  return [x, pool.options.max]
}))

diff('idleTimeoutMillis', driver => pooled(driver, { idleTimeoutMillis: 100 }, async pool => {
  await pool.query('select 1')
  const before = counts(pool)
  await delay(400)
  return [before, counts(pool)]
}))

diff('idleTimeoutMillis 0 and min', async driver => [
  await pooled(driver, { idleTimeoutMillis: 0 }, async pool => (await pool.query('select 1'), await delay(200), counts(pool))),
  await pooled(driver, { idleTimeoutMillis: 50, min: 1 }, async pool => (await pool.query('select 1'), await delay(200), counts(pool)))
])

diff('maxLifetimeSeconds', driver => pooled(driver, { maxLifetimeSeconds: 0.2, idleTimeoutMillis: 0 }, async pool => {
  const pid = async() => (await pool.query('select pg_backend_pid() as x')).rows[0].x
      , a = await pid()
      , b = await pid()
  await delay(500)
  return [a === b, b === await pid()]
}))

diff('connectionTimeoutMillis waiting for a client', driver => pooled(driver, { max: 1, connectionTimeoutMillis: 100 }, async pool => {
  const a = await pool.connect()
      , start = Date.now()
      , x = await pool.connect().catch(failure)
      , y = await pool.query('select 1').catch(failure)
      , time = Date.now() - start
  a.release()
  return [x, y, time > 150 && time < 1000, await settle(pool.query('select 1 as x'))]
}))

diff('connectionTimeoutMillis of a server that does not answer', async driver => {
  const server = net.createServer(() => {}).listen(0)
  await new Promise(r => server.once('listening', r))
  const start = Date.now()
      , out = await single(driver, { port: server.address().port, connectionTimeoutMillis: 200 }, () => 'connected')
  server.close()
  return [out, Date.now() - start < 1500]
})

diff('onConnect', driver => {
  const log = []
  return pooled(driver, { max: 1, onConnect: async client => { await delay(20); await client.query('set application_name = hook'); log.push('hook') } }, async pool => {
    pool.on('connect', () => log.push('connect'))
    log.push(await setting('application_name')(pool), await setting('application_name')(pool))
    return log
  })
})

diff('onConnect that is not async', driver => pooled(driver, {
  max: 1, onConnect: client => { client.query('set application_name = hook') }
}, setting('application_name')))

;[
  async() => { throw new Error('no') }, () => { throw new Error('no') }, client => client.query('selec')
].forEach((onConnect, i) => diff('onConnect that fails ' + i, driver => pooled(driver, { max: 1, onConnect }, async pool => [
  await pool.query('select 1').catch(e => e.message),
  await pool.connect().catch(e => e.message),
  counts(pool)
])))

diff('the connect event', driver => pooled(driver, { max: 2 }, async pool => {
  let n = 0
  pool.on('connect', client => {
    n++
    client.query('set application_name = event')
    client.query('set work_mem = \'1MB\'')
  })
  return [
    await Promise.all([1, 2, 3, 4].map(async() => [await setting('application_name')(pool), await setting('work_mem')(pool)])),
    n > 0 && n < 3
  ]
}))

diff('events', driver => pooled(driver, { max: 1 }, async pool => {
  const log = []
  let client = null
  ;['connect', 'acquire', 'release', 'remove'].forEach(k => pool.on(k, (...xs) => log.push([k, xs[k === 'release' ? 1 : 0] === client || client === null])))
  client = await pool.connect()
  client.release()
  ;(await pool.connect()).release()
  ;(await pool.connect()).release(new Error('broken'))
  await delay(50)
  return [log, counts(pool)]
}))

diff('release', driver => pooled(driver, { max: 1 }, async pool => {
  const pid = client => client.query('select pg_backend_pid() as x').then(x => x.rows[0].x)
      , out = []
  let last = null
  for (const x of [undefined, true, false, new Error('x'), null]) {
    const client = await pool.connect()
        , now = await pid(client)
    out.push(now === last)
    last = now
    client.release(x)
    try {
      client.release()
      out.push('released twice')
    } catch (e) {
      out.push(e.message)
    }
  }
  return out
}))

diff('release while queries run', driver => pooled(driver, { max: 1 }, async pool => {
  const client = await pool.connect()
      , xs = [settle(client.query('select pg_sleep(0.05)')), settle(client.query('select 1 as x')), settle(client.query('selec'))]
  client.release()
  return Promise.all([...xs, settle(pool.query('select 2 as x'))])
}))

diff('end', async({ Pool }) => {
  const pool = new Pool(base)
      , running = settle(pool.query('select pg_sleep(0.05), 1 as x'))
  await delay(20)
  const ended = pool.end()
  return [
    await running, await pool.end().catch(e => e.message), await ended, pool.ended,
    await pool.query('select 1').catch(failure), await pool.connect().catch(failure), counts(pool)
  ]
})

diff('end waits for the clients', async({ Pool }) => {
  const pool = new Pool(base)
      , client = await pool.connect()
      , log = []
      , ended = pool.end().then(() => log.push('ended'))
  await delay(50)
  log.push((await client.query('select 1 as x')).rows[0].x)
  client.release()
  await ended
  return log
})

diff('a transaction', driver => pooled(driver, { max: 1 }, async pool => {
  const client = await pool.connect()
      , out = []
  for (const text of [
    'begin', 'create temp table tx(a int)', 'savepoint s', 'selec', 'select 1', 'rollback to s', 'insert into tx values (1)', 'commit',
    'select * from tx', 'commit', 'rollback', 'begin isolation level serializable', 'select 1/0', 'commit', 'select 2 as x'
  ])
    out.push(await settle(client.query(text)))
  client.release()
  return out
}))

diff('a transaction left open', driver => pooled(driver, { max: 1 }, async pool => {
  const client = await pool.connect()
  await client.query('begin')
  await client.query('select 1')
  client.release(true)
  return (await pool.query('select now() = statement_timestamp() as x')).rows
}))

// Losing connections

const kill = (driver, pid) => single(driver, { user: 'postgres' }, x => x.query('select pg_terminate_backend($1)', [pid]).then(x => x.rowCount))

diff('an idle client is terminated', driver => pooled(driver, { max: 1 }, async pool => {
  const log = []
  pool.on('error', e => log.push(['error', e.code]))
  pool.on('remove', () => log.push(['remove']))
  const { rows: [{ x }] } = await pool.query('select pg_backend_pid() as x')
  await kill(driver, x)
  await delay(100)
  return [log, counts(pool), await settle(pool.query('select 1 as x'))]
}))

diff('a client in use is terminated', driver => pooled(driver, { max: 1 }, async pool => {
  const log = []
      , client = await pool.connect()
  // pg adds an error for the closed socket
  client.once('error', e => (log.push(['client', e.code]), client.on('error', () => {})))
  client.on('end', () => log.push(['end']))
  pool.on('error', e => log.push(['pool', e.code]))
  await kill(driver, client.processID)
  await delay(100)
  log.push(await client.query('select 1').catch(failure))
  client.release(true)
  return [log, await settle(pool.query('select 1 as x'))]
}))

diff('a running query is terminated', driver => pooled(driver, { max: 1 }, async pool => {
  const client = await pool.connect()
  client.on('error', () => {})
  const running = client.query('select pg_sleep(5)').catch(e => e.code)
      , next = client.query('select 1').catch(() => 'failed')
  await delay(50)
  await kill(driver, client.processID)
  const out = [await running, await next]
  client.release(true)
  return [out, await settle(pool.query('select 1 as x'))]
}))

// The client

diff('a client', driver => single(driver, {}, async client => [
  typeof client.processID, client.processID === (await client.query('select pg_backend_pid() as x')).rows[0].x,
  await client.connect().catch(() => 'twice'), client.escapeIdentifier('a"b'), client.escapeLiteral('a\'b\\')
]))

;[false, true].forEach(pipeline => {
  diff('queries before the connection with pipeline ' + pipeline, async({ Client }) => {
    const client = new Client({ ...base, pipeline })
        , xs = [1, 2, 3].map(x => settle(client.query('select $1::int as x', [x])))
    await client.connect()
    const out = await Promise.all(xs)
    await client.end()
    return out
  })

  diff('end waits for the queries with pipeline ' + pipeline, async({ Client }) => {
    const client = new Client({ ...base, pipeline })
        , log = []
    client.on('end', () => log.push('end'))
    await client.connect()
    const xs = [1, 2, 3].map(x => client.query('select pg_sleep(0.02), $1::int as x', [x]).then(x => log.push(x.rows[0].x)))
    if (pipeline || driver(Client))
      await client.end()
    else
      await Promise.all(xs).then(() => client.end())
    await Promise.all(xs)
    return log
  })

  diff('the order of queries with pipeline ' + pipeline, driver => single(driver, { pipeline }, async client => {
    const log = []
    // Answers that arrive together settle in the same tick, errors a few microtasks later here
    await Promise.all(['select pg_sleep(0.05)', 'selec', 'select 1', 'begin', 'select 1/0', 'select 2', 'rollback', 'select 3'].map((x, i) =>
      client.query(x).then(x => log.push([i, x.command]), e => log.push([i, e.code]))
    ))
    return pipeline ? log.sort((a, b) => a[0] - b[0]) : log
  }))
})

// pg drops what is queued when a client without pipeline ends
function driver(Client) {
  return Client !== pg.Client
}

diff('a client that ended', async({ Client }) => {
  const client = new Client(base)
  await client.connect()
  await client.end()
  return [await client.query('select 1').catch(failure), await client.connect().catch(failure)]
})

;['client', 'pool'].forEach(kind => diff('listen and notices on a ' + kind, async driver => {
  const run = async client => {
    const log = []
    client.on('notification', x => log.push([x.channel, x.payload, x.processId === client.processID]))
    client.on('notice', x => log.push([x.severity, x.message, x.code]))
    await client.query('listen ch')
    await client.query('notify ch')
    await client.query('select pg_notify($1, $2)', ['ch', 'é'])
    await client.query('do $$ begin raise notice \'hey\'; end $$')
    await single(driver, {}, x => x.query('notify ch, \'other\''))
    await delay(50)
    await client.query('unlisten *')
    return log
  }
  return kind === 'client'
    ? single(driver, {}, run)
    : pooled(driver, {}, async pool => {
      const a = await pool.connect()
          , b = await pool.connect()
          , others = []
      b.on('notification', x => others.push(x.payload))
      const log = await run(a)
      a.release()
      b.release()
      return [log, others]
    })
}))

diff('escaping', async({ escapeIdentifier, escapeLiteral }) => ['a', '"', 'a\'', 'a\\', '', '\\\''].map(x => [escapeIdentifier(x), escapeLiteral(x)]))

diff('a stack with the caller', driver => pooled(driver, {}, async pool => {
  async function caller() { await pool.query('selec') }
  async function other() {
    const client = await pool.connect()
    try {
      await client.query('selec')
    } finally {
      client.release()
    }
  }
  return [await caller().catch(e => e.stack.includes('caller')), await other().catch(e => e.stack.includes('other'))]
}))

diff('allowExitOnIdle', driver => {
  const code = 'import x from ' + JSON.stringify(driver === pg ? 'pg' : '../../src/pg.js') + '\n'
    + 'const pool = new x.Pool({ ...' + JSON.stringify(base) + ', allowExitOnIdle: true })\n'
    + 'console.log((await pool.query("select 1 as x")).rows[0].x)'
      , start = Date.now()
      , { stdout, status } = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', cwd: import.meta.dirname })
  return Promise.resolve([stdout, status, Date.now() - start < 4000])
})

exec('psql', ['-c', 'grant all on schema public to public', 'postgres_js_test'])
