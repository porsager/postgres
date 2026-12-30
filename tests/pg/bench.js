// Compares the speed of src/pg.js with pg and with Postgres.js itself, about a minute in all.
// Each driver has a process of its own that stays warm. They take short turns, and every round
// compares two drivers that ran one after the other, half of the time in the opposite order.
// It is steadier with the server and this on different CPUs, see taskset.
import { fork } from 'child_process'
import { fileURLToPath } from 'url'
import { drivers, base } from './oracle.js'
import postgres from '../../src/index.js'

const rounds = +process.env.ROUNDS || 10
    , ms = +process.env.MS || 70
    , columns = 'id, name, email, age, active, created, score, meta, tags'
    , one = 'select ' + columns + ' from bench where id = $1'
    , many = 'select ' + columns + ' from bench where id > $1 limit 1000'
    , insert = 'insert into bench_log(a, b, c, d) values ($1, $2, $3, $4)'
    , data = { a: 1, b: ['x', 'y'] }

const modes = {
  'pg again': () => like(drivers.pg, {}),
  pg: () => like(drivers.pg, {}),
  compat: () => like(drivers.compat, {}),
  'pg named': () => like(drivers.pg, {}, true),
  'compat named': () => like(drivers.compat, {}, true),
  'pg pipeline': () => like(drivers.pg, { pipeline: true }),
  'compat pipeline': () => like(drivers.compat, { pipeline: true }),
  'compat fast': () => like(drivers.compat, { pipeline: true, prepare: true }),
  'postgres.js': native
}

// What is compared with what, and the least of its speed to reach. The first one is only the noise.
const goals = [
  ['pg again', 'pg', 0], ['compat', 'pg', 0.9], ['compat named', 'pg named', 0.9], ['compat pipeline', 'pg pipeline', 0.9],
  ['compat fast', 'postgres.js', 0.8]
]

let i = 0
const id = () => 1 + (i = (i + 7919) % 9000)
    , now = new Date()

function like({ Pool }, options, named) {
  const pool = new Pool({ ...base, max: 10, idleTimeoutMillis: 0, ...options })
      , q = (name, text, values) => named ? { name, text, values } : { text, values }
  let held
  return {
    one: async() => (await pool.query(q('one', one, [id()]))).rows[0].id,
    many: async() => (await pool.query(q('many', many, [id()]))).rows.length,
    insert: async() => (await pool.query(q('insert', insert, [id(), 'text', now, data]))).rowCount,
    client: async() => {
      const client = await pool.connect()
      try {
        return (await client.query(q('one', one, [id()]))).rows[0].id
      } finally {
        client.release()
      }
    },
    transaction: async() => {
      const client = await pool.connect()
      try {
        await client.query('begin')
        await client.query(q('one', one, [id()]))
        const x = await client.query(q('one', one, [id()]))
        await client.query('commit')
        return x.rows[0].id
      } finally {
        client.release()
      }
    },
    together: async() => {
      held || (held = await pool.connect())
      return (await Promise.all(Array.from({ length: 20 }, () => held.query(q('one', one, [id()]))))).length
    },
    end: () => (held && held.release(), pool.end())
  }
}

function native() {
  const sql = postgres({ ...base, max: 10 })
      , get = sql => sql`select id, name, email, age, active, created, score, meta, tags from bench where id = ${ id() }`
  let held
  return {
    one: async() => (await get(sql))[0].id,
    many: async() => (await sql`select id, name, email, age, active, created, score, meta, tags from bench where id > ${ id() } limit 1000`).length,
    insert: async() => (await sql`insert into bench_log(a, b, c, d) values (${ id() }, ${ 'text' }, ${ now }, ${ data })`).count,
    client: async() => {
      const reserved = await sql.reserve()
      try {
        return (await get(reserved))[0].id
      } finally {
        reserved.release()
      }
    },
    transaction: () => sql.begin(async sql => (await get(sql), (await get(sql))[0].id)),
    together: async() => {
      held || (held = await sql.reserve())
      return (await Promise.all(Array.from({ length: 20 }, () => get(held)))).length
    },
    end: () => (held && held.release(), sql.end())
  }
}

const cases = {
  'one row, one at a time': ['one', 1],
  'one row, 100 at a time': ['one', 100],
  '1000 rows': ['many', 10],
  insert: ['insert', 20],
  'connect, query, release': ['client', 10],
  transaction: ['transaction', 10],
  '20 queries on a client': ['together', 1]
}

async function measure(fn, width, ms) {
  let n = 0
  globalThis.gc()
  const start = performance.now()
  await Promise.all(Array.from({ length: width }, async() => {
    while (performance.now() - start < ms) {
      if (!await fn())
        throw new Error('Nothing came back')
      n++
    }
  }))
  return n / (performance.now() - start) * 1000
}

process.send ? await child() : await parent()

async function child() {
  const x = modes[process.argv[2]]()
  process.on('message', async message => {
    if (!message) {
      await x.end()
      return process.disconnect()
    }

    const [fn, width] = cases[message.name]
    process.send(await measure(x[fn], width, message.ms))
  })
  process.send('ready')
}

async function parent() {
  await prepare()
  const names = Object.keys(modes)
      , children = {}
      , ask = (mode, message) => new Promise((resolve, reject) => {
        children[mode].once('message', resolve).once('exit', () => reject(new Error(mode + ' ended')))
        message && children[mode].send(message)
      }).finally(() => children[mode].removeAllListeners('exit'))

  for (const mode of names) {
    children[mode] = fork(fileURLToPath(import.meta.url), [mode], { execArgv: ['--no-warnings', '--expose-gc'] })
    await ask(mode)
  }

  const only = process.env.ONLY ? Object.keys(cases).filter(x => x.includes(process.env.ONLY)) : Object.keys(cases)
      , runs = Object.fromEntries(only.map(name => [name, Object.fromEntries(names.map(mode => [mode, []]))]))

  // The first two rounds only warm up
  for (let round = -2; round < rounds; round++) {
    for (const name of only) {
      for (const mode of round % 2 ? names : [...names].reverse()) {
        const speed = await ask(mode, { name, ms: round < 0 ? ms * 2 : ms })
        round < 0 || runs[name][mode].push(speed)
      }
    }
  }
  names.forEach(mode => children[mode].send(null))

  let missed = 0
  only.forEach(name => {
    console.log('\n' + name)
    goals.forEach(([a, b, least]) => {
      const [p, q] = [runs[name][a], runs[name][b]]
          , ratio = median(p.map((x, i) => x / q[i]))
          , ok = ratio >= least
      ok || missed++
      console.log((ok ? '  ✅ ' : '  ⛔️ ') + (a + ' / ' + b).padEnd(32) + (Math.round(median(p)) + ' / ' + Math.round(median(q))).padStart(16) + '/s' + ratio.toFixed(2).padStart(8) + 'x')
    })
  })
  console.log(missed ? '\n⛔️ ' + missed + ' slower than they should be' : '\n🎉')
  process.exitCode = missed ? 1 : 0
}

function median(xs) {
  const sorted = [...xs].sort((a, b) => a - b)
  return (sorted[(xs.length - 1) >> 1] + sorted[xs.length >> 1]) / 2
}

async function prepare() {
  await import('../bootstrap.js')
  const pool = new drivers.pg.Pool({ ...base, user: 'postgres' })
  await pool.query(`
    drop table if exists bench, bench_log;
    create table bench(id int primary key, name text, email text, age int, active bool, created timestamptz, score float8, meta jsonb, tags text[]);
    insert into bench select i, 'user ' || i, 'user' || i || '@example.com', i % 90, i % 2 = 0, now(), i * 1.5, jsonb_build_object('k', i), array['a', 'b']
      from generate_series(1, 10000) i;
    create unlogged table bench_log(a int, b text, c timestamptz, d jsonb);
    grant all on bench, bench_log to public
  `)
  await pool.query('vacuum analyze bench')
  await pool.end()
}
