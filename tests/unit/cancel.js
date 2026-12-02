import { t } from '../test.js'
import postgres from '../../src/index.js'
import { Clock, Random } from '../sim/net.js'
import { Server } from '../sim/server.js'

t('A canceled sql.batch leaves no cancel_timeout timer behind', async() => {
  const clock = Clock()
      , server = Server({ clock, random: Random(1), delay: 0, split: 0 })
      , sql = postgres({
        host: 'sim', port: 5432, user: 'sim', database: 'sim', max: 1, fetch_types: false,
        max_lifetime: 0, idle_timeout: 0, cancel_timeout: 5, timers: clock.timers,
        socket: () => server.socket()
      })

  const q = sql.batch([sql`select 1 as id, 0 as scope sleep(1000)`])
  let code
  q.then(() => code = 'resolved', e => code = e.code)
  await clock.run(100)
  q.cancel()
  await clock.run(200)
  await clock.run(300)
  return ['57014,0', code + ',' + clock.pending]
})

t('Canceling a sql.batch queued behind another query honors cancel_timeout', async() => {
  const clock = Clock()
      , server = Server({ clock, random: Random(1), delay: 0, split: 0 })
      , sql = postgres({
        host: 'sim', port: 5432, user: 'sim', database: 'sim', max: 1, prepare: true, fetch_types: false,
        connect_timeout: 2, max_lifetime: 0, idle_timeout: 0, cancel_timeout: 0.1, timers: clock.timers,
        socket: () => server.socket()
      })

  sql`select ${ 1 }::int as id, ${ 0 }::int as scope`.catch(() => {})
  await clock.run(100)
  sql`select ${ 2 }::int as id, ${ 0 }::int as scope sleep(${ 100000 }::int)`.catch(() => {})
  await clock.run(110)
  const q = sql.batch([sql`select ${ 3 }::int as id, ${ 0 }::int as scope`])
  let done = false
  let canceled = false
  q.then(() => done = true, () => done = true)
  await clock.run(120)
  q.cancel().then(() => canceled = true, () => canceled = true)
  await clock.run(1000)
  const result = [done, canceled]
  sql.end({ timeout: 0 })
  await clock.run(1100)
  return [[true, true] + '', result + '']
})

t('Calling signal() again removes the previous abort listener', async() => {
  const clock = Clock()
      , server = Server({ clock, random: Random(1), delay: 0, split: 0 })
      , sql = postgres({
        host: 'sim', port: 5432, user: 'sim', database: 'sim', max: 1, fetch_types: false,
        max_lifetime: 0, idle_timeout: 0, timers: clock.timers,
        socket: () => server.socket()
      })
      , ac1 = new AbortController()
      , ac2 = new AbortController()

  const q = sql`select 1 as id, 0 as scope sleep(100)`.signal(ac1.signal).signal(ac2.signal)
  let outcome
  q.then(rows => outcome = 'rows:' + rows.length, e => outcome = 'err:' + e.code)
  await clock.run(20)
  ac1.abort()
  await clock.run(200)
  return ['rows:1', outcome]
})

t('Cursor async iterator clears query_timeout timer and abort listener on completion', async() => {
  const clock = Clock()
      , server = Server({ clock, random: Random(1), delay: 0, split: 0 })
      , sql = postgres({
        host: 'sim', port: 5432, user: 'sim', database: 'sim', max: 1, fetch_types: false,
        max_lifetime: 0, idle_timeout: 0, query_timeout: 5, timers: clock.timers,
        socket: () => server.socket()
      })
      , ac = new AbortController()
      , q = sql`select 1 as id, 0 as scope`.signal(ac.signal)

  let removed = false
  const origRemove = ac.signal.removeEventListener.bind(ac.signal)
  ac.signal.removeEventListener = (...args) => (removed = true, origRemove(...args))

  const rows = []
  const iter = q.cursor(1)[Symbol.asyncIterator]()
  const done = (async() => {
    for (;;) {
      const step = await iter.next()
      if (step.done) break
      rows.push(...step.value)
    }
  })()
  await clock.run(200)
  await done
  return ['1,true,0', rows.length + ',' + removed + ',' + clock.pending]
})

function late(clock, server, ms, opened = []) {
  return () => {
    const socket = server.socket()
        , end = socket.end
    opened.push(socket)
    socket.end = data => data && data.length === 16 && Buffer.from(data).readInt32BE(4) === 80877102
      ? (opened.pop(), ms === Infinity || clock.timers.setTimeout(() => end.call(socket, data), ms), socket)
      : end.call(socket, data)
    return socket
  }
}

t('A cancel that reaches the server after its query finished does not cancel the next query', async() => {
  const outcomes = []
  for (const how of ['signal', 'cancel', 'query_timeout', 'batch']) {
    const clock = Clock()
        , server = Server({ clock, random: Random(1), delay: 0, split: 0 })
        , sql = postgres({
          host: 'sim', port: 5432, user: 'sim', database: 'sim', max: 1, fetch_types: false,
          max_lifetime: 0, idle_timeout: 0, query_timeout: how === 'query_timeout' ? 0.2 : 0, timers: clock.timers,
          socket: late(clock, server, 100)
        })
        , ac = new AbortController()
        , slow = 'select 1 as id, 0 as scope sleep(250)'
        , first = how === 'batch' ? sql.batch([sql.unsafe(slow)]) : sql.unsafe(slow).signal(ac.signal)

    clock.timers.setTimeout(() => how === 'signal' ? ac.abort() : first.cancel(), 200)
    const outcome = first.then(() => 'ran', e => e.code)
        .then(async x => [x, await sql`select 2 as id, 0 as scope sleep(100)`.then(() => 'ran', e => e.code)])
    await clock.run(1000)
    outcomes.push(how + ' ' + (await outcome).join(' '))
    sql.end({ timeout: 0 })
    await clock.run(2000)
  }
  return [
    'signal ran ran,cancel ran ran,query_timeout ran ran,batch ran ran',
    outcomes.join()
  ]
})

t('A cancel the server never closes retires its connection, and the next query runs on a new one', async() => {
  const clock = Clock()
      , server = Server({ clock, random: Random(1), delay: 0, split: 0 })
      , opened = []
      , sql = postgres({
        host: 'sim', port: 5432, user: 'sim', database: 'sim', max: 1, fetch_types: false,
        max_lifetime: 0, idle_timeout: 0, cancel_timeout: 0.1, timers: clock.timers,
        socket: late(clock, server, Infinity, opened)
      })
      , first = sql`select 1 as id, 0 as scope sleep(50)`

  clock.timers.setTimeout(() => first.cancel(), 20)
  const outcome = first.then(() => 'ran', e => e.code)
      .then(async x => [x, await sql`select 2 as id, 0 as scope`.then(() => 'ran', e => e.code)])
  await clock.run(1000)
  const result = [...await outcome, opened.length, opened[0].destroyed]
  sql.end({ timeout: 0 })
  await clock.run(2000)
  return ['ran,ran,2,true', result.join()]
})
