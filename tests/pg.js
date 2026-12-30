import net from 'net'
import { spawnSync } from 'child_process'
import { t } from './test.js'
import { postgres, options, login_scram, delay, rel } from './setup.js'
import pg, { Pool, Client, DatabaseError, types, defaults, escapeIdentifier, escapeLiteral } from '../src/pg.js'

// tests/pg compares all of this with pg itself

const base = { host: 'localhost', port: options.port || 5432, user: options.user, database: options.db }

async function pooled(options, fn) {
  const pool = new Pool({ ...base, ...options })
  try {
    return await fn(pool)
  } finally {
    await pool.end()
  }
}

async function connected(options, fn) {
  const client = await new Client({ ...base, ...options }).connect()
  try {
    return await fn(client)
  } finally {
    await client.end()
  }
}

// What is written on the socket. connect() puts back the write of net.Socket, so it is replaced after it
const recorded = writes => () => {
  const socket = new net.Socket()
      , { write } = socket
  return socket.once('connect', () => socket.write = (x, ...xs) => {
    writes.push(x.toString('latin1'))
    return write.call(socket, x, ...xs)
  })
}

const value = (x, text, ...values) => x.query(text, values).then(({ rows }) => rows[0].x)

t('pg: a result', () => pooled({}, async pool => {
  const x = await pool.query('select $1::int as a, $2 as b', [1, 'x'])
  return [
    '{"command":"SELECT","rowCount":1,"oid":null,"rows":[{"a":1,"b":"x"}],"fields":['
    + '{"name":"a","tableID":0,"columnID":0,"dataTypeID":23,"format":"text"},{"name":"b","tableID":0,"columnID":0,"dataTypeID":25,"format":"text"}]}',
    JSON.stringify(x) + (Object.getPrototypeOf(x.rows) === Array.prototype ? '' : 'not an array')
  ]
}))

t('pg: many statements give many results', () => pooled({}, async pool => {
  const xs = await pool.query('select 1 as x; select 2 as x, 3 as y')
  return ['1,2', xs.map(x => x.rows[0].x).join()]
}))

t('pg: rows as arrays', () => pooled({}, async pool =>
  ['[[1,2]]', JSON.stringify((await pool.query({ text: 'select 1 as a, 2 as a', rowMode: 'array' })).rows)]
))

t('pg: parameters are sent as text', () => pooled({}, async pool => {
  const date = new Date(2024, 0, 2, 3, 4, 5, 678)
      , { rows: [x] } = await pool.query(
        'select $1::jsonb as json, $2::jsonb as object, $3::int[] as list, $4::int as nothing, $5::timestamp as date, $6::text as number',
        ['{"a":1}', { b: 2 }, [1, null], undefined, date, 5]
      )
  return ['{"a":1}{"b":2}[1,null]null5' + +date, JSON.stringify(x.json) + JSON.stringify(x.object) + JSON.stringify(x.list) + x.nothing + x.number + +x.date]
}))

t('pg: buffers are sent as they are', () => pooled({}, async pool => {
  const x = Buffer.from([0, 255, 92, 39])
      , { rows: [row] } = await pool.query({ name: 'buffers', text: 'select $1::bytea as a, $2::text as b, $3::bytea[] as c', values: [x, Buffer.from('é'), [x]] })
  return ['00ff5c27é00ff5c27', row.a.toString('hex') + row.b + row.c[0].toString('hex')]
}))

t('pg: dates are local', () => pooled({}, async pool => {
  const { rows: [x] } = await pool.query('select \'2024-01-02\'::date as a, \'2024-01-02 03:04:05\'::timestamp as b, array[\'2024-01-02\'::date] as c')
  return [
    [new Date(2024, 0, 2), new Date(2024, 0, 2, 3, 4, 5), new Date(2024, 0, 2)].map(Number).join(),
    [x.a, x.b, x.c[0]].map(Number).join()
  ]
}))

t('pg: intervals, points and circles', () => pooled({}, async pool => {
  const { rows: [x] } = await pool.query('select \'1 year -2 days -00:00:01.5\'::interval as a, \'(1,2)\'::point as b, \'<(1,2),3>\'::circle as c')
  return [
    '{"years":1,"days":-2,"seconds":-1,"milliseconds":-500}{"x":1,"y":2}{"x":1,"y":2,"radius":3}P1Y0M-2DT0H0M-1.5S',
    JSON.stringify(x.a) + JSON.stringify(x.b) + JSON.stringify(x.c) + x.a.toISO()
  ]
}))

t('pg: an interval is a parameter', () => pooled({}, async pool => {
  const x = await value(pool, 'select \'1 mon -2 days 03:00:00.25\'::interval as x')
  return ['1 mon -2 days +03:00:00.25', await value(pool, 'select $1::interval::text as x', x)]
}))

t('pg: only named queries are prepared', () => connected({}, async client => {
  const count = () => value(client, 'select count(*)::int as x from pg_prepared_statements')
      , out = []
  await client.query('select $1::int', [1])
  out.push(await count())
  await client.query({ name: 'n', text: 'select $1::int', values: [1] })
  await client.query({ name: 'n', values: [2] })
  out.push(await count())
  return ['0,1', out.join()]
}))

t('pg: a query without a name follows the table when a column changes', () => connected({}, async client => {
  await client.query('create temp table changing(x text)')
  await client.query('insert into changing values (\'1\')')
  const read = () => client.query('select * from changing where $1::int = 1', [1]).then(x => JSON.stringify(x.rows[0]))
      , seen = []

  for (let i = 0; i < 20; i++)
    seen[i] = await read()

  await client.query('alter table changing alter x type int using x::int')
  seen.push(await read())
  await client.query('alter table changing rename x to y')
  seen.push(await read())
  return ['{"x":"1"} {"x":1} {"y":1}', [...new Set(seen)].join(' ')]
}))

t('pg: prepare prepares every query with parameters', () => connected({ prepare: true }, async client => {
  await client.query('select $1::int', [1])
  return [1, await value(client, 'select count(*)::int as x from pg_prepared_statements')]
}))

t('pg: queries wait for the ones before them, unless pipeline is on', async() => {
  const early = async(kind, pipeline) => {
    const writes = []
    return kind({ max: 1, pipeline, stream: recorded(writes) }, async x => {
      const xs = [x.query('select pg_sleep(0.1)'), x.query('select $1::int', [2])]
      await delay(50)
      const sent = writes.join('').includes('select $1::int')
      await Promise.all(xs)
      return sent
    })
  }
  return ['false,true,false,true', [
    await early(connected, false), await early(connected, true), await early(pooled, false), await early(pooled, true)
  ].join()]
})

t('pg: a query with parameters takes one round trip', () => {
  const writes = []
  return connected({ stream: recorded(writes) }, async client => {
    writes.length = 0
    await client.query('select $1::int, $2::text, $3::bytea', [1, 'x', Buffer.from('x')])
    return [1, writes.length]
  })
})

t('pg: errors have the names of pg', () => pooled({}, async pool => {
  await pool.query('drop table if exists pg_errors')
  await pool.query('create table pg_errors(id int constraint one unique)')
  const e = await pool.query('insert into pg_errors values (1), (1)').catch(e => e)
  await pool.query('drop table pg_errors')
  return ['true,23505,one,pg_errors,public', [e instanceof DatabaseError, e.code, e.constraint, e.table, e.schema].join()]
}))

t('pg: a failed query leaves the ones around it alone', () => connected({}, async client => {
  const xs = await Promise.allSettled([value(client, 'select 1 as x'), client.query('selec'), value(client, 'select 3 as x')])
  return ['1,42601,3', xs.map(x => x.value || x.reason.code).join()]
}))

t('pg: transactions', () => pooled({}, async pool => {
  const client = await pool.connect()
  await client.query('begin')
  const failed = await client.query('select 1/0').catch(e => e.code)
      , aborted = await client.query('select 1').catch(e => e.code)
      , { command } = await client.query('commit')
  client.release()
  return ['22012,25P02,ROLLBACK', [failed, aborted, command].join()]
}))

t('pg: release returns the client, or closes it with an error', () => pooled({ max: 1 }, async pool => {
  const a = await pool.connect()
      , pid = a.processID
  a.release()
  const b = await pool.connect()
      , same = a === b && b.processID === pid
  b.release(true)
  const c = await pool.connect()
      , other = c.processID !== pid
  c.release()
  return ['true,true,Release called on client which has already been released to the pool.', [same, other, thrown(() => c.release())].join()]
}))

t('pg: the pool counts its clients', () => pooled({ max: 1 }, async pool => {
  const a = await pool.connect()
      , b = pool.connect()
  await delay(10)
  const x = [pool.totalCount, pool.idleCount, pool.waitingCount]
  a.release()
  ;(await b).release()
  return ['1,0,1,1,1,0', [...x, pool.totalCount, pool.idleCount, pool.waitingCount].join()]
}))

t('pg: the connect event comes before the first query', () => pooled({ max: 2 }, async pool => {
  pool.on('connect', client => {
    client.query('set application_name = first')
    client.query('set application_name = second')
  })
  const xs = await Promise.all([1, 2, 3, 4].map(() => value(pool, 'show application_name'.replace('show ', 'select current_setting(\'') + '\') as x')))
  return ['second,second,second,second', xs.join()]
}))

t('pg: onConnect is awaited, and its error rejects', async() => {
  const name = onConnect => pooled({ max: 1, onConnect }, pool => value(pool, 'select current_setting(\'application_name\') as x').catch(e => e.message))
  return ['hook,no', [
    await name(async client => { await delay(10); await client.query('set application_name = hook') }),
    await name(async() => { throw new Error('no') })
  ].join()]
})

t('pg: notifications reach the client that listens', () => pooled({}, async pool => {
  const [a, b] = [await pool.connect(), await pool.connect()]
      , log = []
  a.on('notification', x => log.push('a', x.channel, x.payload))
  b.on('notification', () => log.push('b'))
  await a.query('listen pg_test')
  await b.query('notify pg_test, \'hey\'')
  await delay(20)
  a.release(true)
  b.release()
  return ['a,pg_test,hey', log.join()]
}))

t('pg: a lost connection gives an error and is replaced', () => pooled({ max: 1 }, async pool => {
  const log = []
  pool.on('error', e => log.push(e.code))
  pool.on('remove', () => log.push('remove'))
  const pid = await value(pool, 'select pg_backend_pid() as x')
      , admin = postgres({ max: 1 })
  await admin`select pg_terminate_backend(${ pid })`
  await delay(50)
  await admin.end()
  return ['57P01,remove,1', [...log, await value(pool, 'select 1 as x')].join()]
}))

t('pg: query_timeout', () => pooled({ max: 1, query_timeout: 50 }, async pool => [
  'Query read timeout,1',
  [await pool.query('select pg_sleep(2)').catch(e => e.message), await value(pool, 'select 1 as x')].join()
]))

t('pg: the connection string wins over the options', () => pooled({
  connectionString: 'postgres://' + login_scram.user + ':' + login_scram.pass + '@localhost:' + base.port + '/' + base.database + '?application_name=url&schema=x',
  user: 'nope',
  application_name: 'option'
}, async pool => [
  login_scram.user + ',url', await value(pool, 'select current_user || \',\' || current_setting(\'application_name\') as x')
]))

t('pg: sslmode=require verifies the certificate', async() => {
  const ssl = mode => pooled({ connectionString: 'postgres://' + base.user + '@localhost:' + base.port + '/' + base.database + '?sslmode=' + mode }, pool =>
    value(pool, 'select ssl as x from pg_stat_ssl where pid = pg_backend_pid()').catch(e => e.code)
  )
  return ['DEPTH_ZERO_SELF_SIGNED_CERT,true,false', [await ssl('require'), await ssl('no-verify'), await ssl('disable')].join()]
})

t('pg: type parsers', async() => {
  const text = 'select 1::int8 as a, 2::int4 as b'
      , row = (options, query) => pooled(options, async pool => JSON.stringify((await pool.query({ text, ...query })).rows[0]))
      , custom = { getTypeParser: oid => oid === 23 ? x => 'custom ' + x : types.getTypeParser(oid) }
      , before = types.getTypeParser(20)
      , out = [await row(), await row({ types: custom }), await row({}, { types: custom })]

  types.setTypeParser(types.builtins.INT8, Number)
  out.push(await row())
  types.setTypeParser(20, 'text', before)
  defaults.parseInt8 = true
  out.push(await row())
  defaults.parseInt8 = false
  out.push(await row())
  return [
    '{"a":"1","b":2}{"a":"1","b":"custom 2"}{"a":"1","b":"custom 2"}{"a":1,"b":2}{"a":1,"b":2}{"a":"1","b":2}',
    out.join('')
  ]
})

t('pg: queries wait for the client to connect, and end for the queries', async() => {
  const client = new Client(base)
      , xs = [1, 2, 3].map(x => value(client, 'select $1::int as x', x))
  await client.connect()
  await client.end()
  return ['1,2,3', (await Promise.all(xs)).join()]
})

t('pg: callbacks and query objects throw', () => pooled({}, async pool => [
  4, [
    () => pool.query('select 1', () => {}), () => pool.query('select 1', [], () => {}), () => pool.connect(() => {}), () => pool.query({ submit() {} })
  ].filter(fn => /not supported/.test(thrown(fn))).length
]))

t('pg: options it ignores give one warning', async() => {
  const code = 'import { Pool } from ' + JSON.stringify(rel('../src/pg.js').href) + '\nnew Pool({ maxUses: 5, log: () => {}, max: 1 })\nnew Pool({ maxUses: Infinity })'
      , { stderr } = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' })
  return ['ignores the options log, maxUses', (stderr.match(/ignores the options .*/g) || []).join()]
})

t('pg: escaping', async() => ['"a""b" \'a\'\'b\'  E\'\\\\\'', [escapeIdentifier('a"b'), escapeLiteral('a\'b'), escapeLiteral('\\')].join(' ')])

t('pg: the default export has everything', async() => [true, pg.Pool === Pool && pg.Client === Client && pg.types === types && pg.defaults === defaults])

t('release(true) closes a reserved connection and what runs on it', async() => {
  const sql = postgres({ ...options, max: 1 })
      , a = await sql.reserve()
      , [{ pid }] = await a`select pg_backend_pid() as pid`
      , running = a`select pg_sleep(5)`.catch(e => e.code)
  await delay(20)
  a.release(true)
  const code = await running
      , [x] = await sql`select pg_backend_pid() as pid`
  await sql.end()
  return ['CONNECTION_DESTROYED,true', [code, x.pid !== pid].join()]
})

function thrown(fn) {
  try {
    fn()
  } catch (e) {
    return e.message
  }
}
