import dc from 'diagnostics_channel'
import { AsyncLocalStorage } from 'async_hooks'
import { t } from './test.js'
import { postgres, options, delay } from './setup.js'

function record(name) {
  const events = []
      , channel = dc.tracingChannel(name)
      , handlers = Object.fromEntries(['start', 'end', 'asyncStart', 'asyncEnd', 'error'].map(event =>
        [event, context => events.push({ event, context, snapshot: { ...context } })]
      ))
  channel.subscribe(handlers)
  return { events, stop: () => channel.unsubscribe(handlers) }
}

function listen(name) {
  const messages = []
      , fn = message => messages.push(message)
  dc.subscribe(name, fn)
  return { messages, stop: () => dc.unsubscribe(name, fn) }
}

t('Tracing: a query publishes start, end, asyncStart and asyncEnd with what it ran', async() => {
  const sql = postgres({ ...options, max: 1 })
  await sql`select 1`
  const { events, stop } = record('postgres:query')
  const [{ x }] = await sql`select ${ 1 }::int as x`
  stop()
  const order = events.map(x => x.event).join()
      , c = events[events.length - 1].context
  return [
    'start,end,asyncStart,asyncEnd|select $1::int as x|SELECT|1|' + sql.options.database + '|true|true|true|1',
    [
      order,
      c.query,
      c.command,
      c.count,
      c.database,
      typeof c.connection === 'number' && c.port === (options.port || 5432) && typeof c.host === 'string',
      c.queued <= c.sent && c.sent <= c.firstByte && c.firstByte <= c.complete,
      c.parameters === undefined,
      x
    ].join('|'),
    await sql.end()
  ]
})

t('Tracing: sent is when the query is written, not when it is accepted', async() => {
  const sql = postgres({ ...options, max: 1 })
      , reserved = await sql.reserve()
  await reserved`select 1`
  const { events, stop } = record('postgres:query')
  let blocked = 0
  const query = reserved.unsafe('select 1').then(x => x)
  queueMicrotask(() => queueMicrotask(() => {
    const until = performance.now() + 30
    while (performance.now() < until);
    blocked = performance.now()
  }))
  await query
  stop()
  const c = events[events.length - 1].context
  reserved.release()
  await sql.end()
  return [true, blocked > 0 && c.sent >= blocked]
})

t('Tracing: parameters are only in the context with debug', async() => {
  const sql = postgres({ ...options, debug: true, max: 1 })
  const { events, stop } = record('postgres:query')
  await sql`select ${ 'secret' }::text as x`
  stop()
  return ['secret', events[0].context.parameters.join(), await sql.end()]
})

t('Tracing: a failing query publishes error with the error, then asyncStart and asyncEnd', async() => {
  const sql = postgres({ ...options, max: 1 })
  const { events, stop } = record('postgres:query')
  await sql`select wat`.catch(() => {})
  stop()
  return [
    'start,end,error,asyncStart,asyncEnd 42703',
    events.map(x => x.event).join() + ' ' + events.find(x => x.event === 'error').context.error.code,
    await sql.end()
  ]
})

t('Tracing: an empty query resolves and has an empty text', async() => {
  const sql = postgres({ ...options, max: 1 })
  const { events, stop } = record('postgres:query')
  const result = await sql.unsafe('')
  stop()
  return [
    'start,end,asyncStart,asyncEnd 0 ""',
    events.map(x => x.event).join() + ' ' + result.length + ' ' + JSON.stringify(events[3].context.query),
    await sql.end()
  ]
})

t('Tracing: a query that fails to build rejects its transaction with debug', async() => {
  const sql = postgres({ ...options, debug: true, max: 1 })
  const { stop } = record('postgres:query')
  const error = await sql.begin(sql => sql`select ${ undefined }`).catch(x => x.code)
  stop()
  return ['UNDEFINED_VALUE', error, await sql.end()]
})

t('Tracing: start runs in the context of the code that made the query', async() => {
  const sql = postgres({ ...options, max: 1 })
      , store = new AsyncLocalStorage()
      , seen = []
      , start = context => seen.push(store.getStore() + ':' + context.query)
  dc.subscribe('tracing:postgres:query:start', start)
  await Promise.all([
    store.run('a', async() => await sql`select 1 as a`),
    store.run('b', async() => await sql`select 2 as b`)
  ])
  dc.unsubscribe('tracing:postgres:query:start', start)
  return ['a:select 1 as a,b:select 2 as b', seen.sort().join(), await sql.end()]
})

t('Tracing: a store bound to start is current while the query is dispatched', async() => {
  const sql = postgres({ ...options, max: 1 })
      , store = new AsyncLocalStorage()
      , channel = dc.tracingChannel('postgres:query')
      , seen = []
      , end = () => seen.push(store.getStore())
  channel.start.bindStore(store, context => 'span for ' + context.queued.toFixed(0).length)
  dc.subscribe('tracing:postgres:query:end', end)
  await sql`select 1`
  channel.start.unbindStore(store)
  dc.unsubscribe('tracing:postgres:query:end', end)
  return [true, seen.length === 1 && seen[0].startsWith('span for'), await sql.end()]
})

t('Tracing: cursors and copy streams finish their trace', async() => {
  const sql = postgres({ ...options, max: 1 })
  const { events, stop } = record('postgres:query')
  for await (const [row] of sql`select generate_series(1, 3) as x`.cursor())
    row
  await sql`select generate_series(1, 3) as x`.cursor(2, () => {})
  const readable = await sql`copy (select 1) to stdout`.readable()
  for await (const x of readable)
    x
  await delay(10)
  stop()
  const done = events.filter(x => x.event === 'asyncEnd').length
      , started = events.filter(x => x.event === 'start').length
  return [true, done === started && started === 3, await sql.end()]
})

t('Tracing: a batch and a describe carry the connection they ran on', async() => {
  const sql = postgres({ ...options, max: 1 })
  await sql`select 1`
  const { events, stop } = record('postgres:query')
  await sql.batch([sql`select 1`, sql`select 2`])
  await sql`select ${ 1 }::int as x`.describe()
  stop()
  const [batch, describe] = events.filter(x => x.event === 'asyncEnd').map(x => x.context)
      , ran = c => typeof c.connection === 'number' && c.port === (options.port || 5432) && typeof c.host === 'string'
        && c.queued <= c.sent && c.sent <= c.firstByte && c.firstByte <= c.complete
  return [
    'null true select $1::int as x true',
    [String(batch.query), ran(batch), describe.query, ran(describe)].join(' '),
    await sql.end()
  ]
})

t('Tracing: connect publishes per attempt, with the backend pid or the error', async() => {
  const { events, stop } = record('postgres:connect')
  const sql = postgres({ ...options, max: 1 })
  await sql`select 1`
  const bad = postgres({ ...options, port: 5434, max: 1, connect_timeout: 1 })
  await bad`select 1`.catch(() => {})
  stop()
  const ok = events.find(x => x.event === 'asyncEnd' && !x.context.error)
      , failed = events.find(x => x.event === 'error')
  return [
    'number ' + (options.port || 5432) + ' ECONNREFUSED 5434',
    [typeof ok.context.result.pid, ok.context.port, failed.context.error.code, failed.context.port].join(' '),
    await sql.end(),
    await bad.end()
  ]
})

t('Tracing: a transaction publishes its outcome', async() => {
  const sql = postgres({ ...options, max: 1 })
  const { events, stop } = record('postgres:transaction')
  await sql.begin(sql => sql`select 1`)
  await sql.begin('read only', async sql => {
    await sql`select 1`
    throw new Error('no')
  }).catch(() => {})
  stop()
  const done = events.filter(x => x.event === 'asyncEnd').map(x => x.context)
  return [
    'commit,rollback read only no true',
    [done.map(x => x.outcome).join(), done[1].mode, done[1].error.message, typeof done[0].connection === 'number'].join(' '),
    await sql.end()
  ]
})

t('Tracing: the pool publishes open, lease, release, idle and close', async() => {
  const { messages, stop } = listen('postgres:pool')
  const sql = postgres({ ...options, max: 1 })
  await sql`select 1`
  const reserved = await sql.reserve()
  reserved.release()
  await sql.end()
  stop()
  const kinds = [...new Set(messages.map(x => x.event))]
  return [
    'open,idle,lease,release,close true',
    ['open', 'idle', 'lease', 'release', 'close'].filter(x => kinds.includes(x)).join()
      + ' ' + messages.every(x => typeof x.stats.connections === 'number')
  ]
})

t('Tracing: notices are published with their connection', async() => {
  const { messages, stop } = listen('postgres:notice')
  const sql = postgres({ ...options, max: 1, onnotice: false })
  await sql`do $$ begin raise notice 'hello'; end $$`
  stop()
  return ['hello true', messages[0].notice.message + ' ' + (typeof messages[0].connection === 'number'), await sql.end()]
})

t('Tracing: without subscribers a query carries no trace', async() => {
  const sql = postgres({ ...options, max: 1 })
  const q = sql`select 1`
  await q
  return [null, q.trace, await sql.end()]
})
