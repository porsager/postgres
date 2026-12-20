import { EventEmitter } from 'events'
import v8 from 'v8'
import vm from 'vm'
import { t } from '../test.js'
import postgres from '../../src/index.js'
import { Queue } from '../../src/pool.js'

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

t('Pool prefers the most recently idle connection so burst connections can expire', async() => {
  const ready = Buffer.concat([
    Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 0]), // AuthenticationOk
    Buffer.from([0x5a, 0, 0, 0, 5, 0x49])        // ReadyForQuery ('I')
  ])
  const ok = Buffer.concat([
    Buffer.from([0x43, 0, 0, 0, 13]),
    Buffer.from('SELECT 1\0'),
    Buffer.from([0x5a, 0, 0, 0, 5, 0x49])
  ])
  const hits = []
  let nextId = 0
  const sql = postgres({
    host: '127.0.0.1',
    port: 5432,
    max: 2,
    max_pipeline: 1,
    fetch_types: false,
    prepare: false,
    socket: () => {
      const id = ++nextId
      const s = new EventEmitter()
      let booted = false
      s.write = data => {
        if (!booted) {
          booted = true
          queueMicrotask(() => s.emit('data', ready))
          return true
        }
        if (data[0] === 0x51) { // Query (simple)
          hits.push(id)
          queueMicrotask(() => s.emit('data', ok))
        }
        return true
      }
      s.end = () => queueMicrotask(() => s.emit('close', false))
      s.destroy = () => queueMicrotask(() => s.emit('close', false))
      s.pause = () => {}
      s.resume = () => {}
      s.ref = () => {}
      s.unref = () => {}
      return s
    }
  })
  try {
    // Hold two concurrent reservations so both connections open; release 1 then 2.
    const r1 = await sql.reserve()
    const r2 = await sql.reserve()
    r1.release()
    await new Promise(r => setImmediate(r))
    r2.release()
    await new Promise(r => setImmediate(r))

    // Subsequent simple queries should keep hitting the most recently idle connection (2),
    // leaving connection 1 untouched so it can age past idle_timeout.
    await sql.unsafe('select 1').simple()
    await sql.unsafe('select 1').simple()
    return ['2,2', hits.join(',')]
  } finally {
    await sql.end({ timeout: 0 })
  }
})
