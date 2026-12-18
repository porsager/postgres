import v8 from 'v8'
import vm from 'vm'
import { t } from '../test.js'
import { Queue } from '../../src/pool.js'
import postgres from '../../src/index.js'
import { Clock, Random } from '../sim/net.js'
import { Server } from '../sim/server.js'

const gc = globalThis.Bun ? () => globalThis.Bun.gc(true) : (v8.setFlagsFromString('--expose-gc'), vm.runInNewContext('gc'))

t('Queue hands items back in order across compaction', async() => {
  const q = Queue()
      , out = []
  for (let i = 0; i < 5000; i++) {
    q.push(i)
    i % 3 === 0 && out.push(q.shift())
  }
  while (q.length)
    out.push(q.shift())
  return [true, out.length === 5000 && out.every((x, i) => x === i)]
})

t('Queue removes, peeks and takes what is left', async() => {
  const q = Queue()
  ;[1, 2, 3, 4].forEach(x => q.push(x))
  q.shift()
  const removed = q.remove(x => x === 3)
      , missing = q.remove(x => x === 9)
  return ['true false 2 2,4 0', [removed, missing, q.peek(), q.take().join(), q.length].join(' ')]
})

t('Queue shifts a long queue in linear time', async() => {
  const time = n => {
    const q = Queue()
    for (let i = 0; i < n; i++)
      q.push({ i })
    const start = performance.now()
    while (q.length)
      q.shift()
    return performance.now() - start
  }
  const best = n => Math.min(...[1, 2, 3, 4, 5].map(() => time(n)))
  time(50000)
  const small = Math.max(best(50000), 1)
      , large = best(400000)
  return [true, large < small * 30]
})

t('Queue stays small when items cycle through it without it ever draining (#747)', async() => {
  const q = Queue()
  q.push('a')
  q.push('b')
  q.push('c')
  for (let i = 0; i < 1000000; i++)
    q.push(q.shift())
  gc()
  const before = process.memoryUsage().heapUsed
  for (let i = 0; i < 1000000; i++)
    q.push(q.shift())
  gc()
  return ['3 true', q.length + ' ' + (process.memoryUsage().heapUsed - before < 1024 * 1024)]
})

function refused() {
  return Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
}

t('A query made during backoff succeeds once the server accepts connections again (#1409)', async() => {
  const clock = Clock()
      , server = Server({ clock, random: Random(1), delay: 0, split: 0 })
  let down = true
    , attempts = 0

  const sql = postgres({
    host: 'sim', port: 5432, user: 'sim', database: 'sim', max: 3, fetch_types: false,
    connect_timeout: 2, max_lifetime: 0, idle_timeout: 0, backoff: () => 5, timers: clock.timers,
    socket: () => (attempts++, down ? Promise.reject(refused()) : server.socket())
  })

  const e1 = sql`select 1 as id, 0 as scope`.then(() => 'ok', e => e.code)
  await clock.run(100)
  const e2 = sql`select 2 as id, 0 as scope`.then(() => 'ok', e => e.code)
  await clock.run(6000)

  down = false
  let res
  const q3 = sql`select 3 as id, 0 as scope`.then(r => res = 'ok:' + r[0].id, e => res = 'err:' + e.code)
  await clock.run(7000)
  const mid = res
  await clock.run(12000)
  await q3
  const end = sql.end({ timeout: 0 })
  await clock.run(13000)
  await end

  return ['ECONNREFUSED ECONNREFUSED undefined ok:3 3', [await e1, await e2, String(mid), res, attempts].join(' ')]
})

t('A reserve() made during backoff succeeds once the server accepts connections again (#1409)', async() => {
  const clock = Clock()
      , server = Server({ clock, random: Random(1), delay: 0, split: 0 })
  let down = true

  const sql = postgres({
    host: 'sim', port: 5432, user: 'sim', database: 'sim', max: 2, fetch_types: false,
    connect_timeout: 2, max_lifetime: 0, idle_timeout: 0, backoff: () => 5, timers: clock.timers,
    socket: () => down ? Promise.reject(refused()) : server.socket()
  })

  const e1 = sql`select 1 as id, 0 as scope`.then(() => 'ok', e => e.code)
  await clock.run(100)
  const e2 = sql`select 2 as id, 0 as scope`.then(() => 'ok', e => e.code)
  await clock.run(6000)

  down = false
  let res
  const r = sql.reserve().then(async c => {
    const rows = await c`select 4 as id, 0 as scope`
    c.release()
    res = 'ok:' + rows[0].id
  }, e => res = 'err:' + e.code)
  await clock.run(12000)
  await r
  const end = sql.end({ timeout: 0 })
  await clock.run(13000)
  await end

  return ['ECONNREFUSED ECONNREFUSED ok:4', [await e1, await e2, res].join(' ')]
})

t('Queries arriving during backoff share one next attempt without stampeding (#1409)', async() => {
  const clock = Clock()
  let attempts = 0

  const sql = postgres({
    host: 'sim', port: 5432, user: 'sim', database: 'sim', max: 3, fetch_types: false,
    connect_timeout: 2, max_lifetime: 0, idle_timeout: 0, backoff: () => 5, timers: clock.timers,
    socket: () => (attempts++, Promise.reject(Object.assign(new Error('attempt ' + attempts), { code: 'ECONNREFUSED' })))
  })

  const e1 = sql`select 1 as id, 0 as scope`.catch(e => e.message)
  await clock.run(100)
  const e2 = sql`select 2 as id, 0 as scope`.catch(e => e.message)
  await clock.run(6000)

  const burst = Array.from({ length: 5 }, (_, i) => sql`select ${ i }::int as id, 0 as scope`.catch(e => e.message))
  await clock.run(8000)
  const beforeBackoff = attempts
  await clock.run(12000)
  const msgs = await Promise.all(burst)
  const end = sql.end({ timeout: 0 })
  await clock.run(13000)
  await end

  return [
    'attempt 1|attempt 2|2|3|true',
    [await e1, await e2, beforeBackoff, attempts, msgs.every(m => m === 'attempt 3')].join('|')
  ]
})

t('queue_timeout bounds a query waiting during backoff (#1409)', async() => {
  const clock = Clock()
      , server = Server({ clock, random: Random(1), delay: 0, split: 0 })
  let down = true

  const sql = postgres({
    host: 'sim', port: 5432, user: 'sim', database: 'sim', max: 2, fetch_types: false,
    connect_timeout: 2, queue_timeout: 1, max_lifetime: 0, idle_timeout: 0, backoff: () => 5, timers: clock.timers,
    socket: () => down ? Promise.reject(refused()) : server.socket()
  })

  const e1 = sql`select 1 as id, 0 as scope`.catch(e => e.code)
  await clock.run(5100)
  const e2 = sql`select 2 as id, 0 as scope`.catch(e => e.code)
  await clock.run(5200)

  down = false
  const e3 = sql`select 3 as id, 0 as scope`.catch(e => e.code)
  await clock.run(6500)
  const got = await e3
  const end = sql.end({ timeout: 0 })
  await clock.run(7000)
  await end

  return ['ECONNREFUSED ECONNREFUSED QUEUE_TIMEOUT', [await e1, await e2, got].join(' ')]
})
