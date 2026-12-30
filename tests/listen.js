import net from 'net'
import { t } from './test.js'
import { postgres, options, delay } from './setup.js'

const until = async(fn, ms = 5000) => {
  const end = Date.now() + ms
  while (!await fn()) {
    if (Date.now() > end)
      throw new Error('Timed out waiting')
    await delay(10)
  }
}

t('listen works with custom types given by name (#1366)', async() => {
  const sql = postgres({ ...options, types: { named: { to: 'text', from: ['text'], serialize: x => x, parse: x => x } } })
  const payload = new Promise(r => sql.listen('named_types', r))
  await delay(50)
  await sql.notify('named_types', 'works')
  return ['works', await payload, await sql.end()]
})

t('listen and notify', async() => {
  const sql = postgres(options)
  const channel = 'hello'
  const result = await new Promise(async r => {
    await sql.listen(channel, r)
    sql.notify(channel, 'works')
  })

  return [
    'works',
    result,
    sql.end()
  ]
})

t('double listen', async() => {
  const sql = postgres(options)
      , channel = 'hello'

  let count = 0

  await new Promise((resolve, reject) =>
    sql.listen(channel, resolve)
    .then(() => sql.notify(channel, 'world'))
    .catch(reject)
  ).then(() => count++)

  await new Promise((resolve, reject) =>
    sql.listen(channel, resolve)
    .then(() => sql.notify(channel, 'world'))
    .catch(reject)
  ).then(() => count++)

  sql.listen('weee', () => {}).then(sql.end)

  return [2, count]
})

t('multiple listeners work after a reconnect', async() => {
  const sql = postgres(options)
      , xs = []

  let listens = 0
  try {
    const s1 = await sql.listen('test', x => xs.push('1', x), () => listens++)
    await sql.listen('test', x => xs.push('2', x))
    await sql.notify('test', 'a')
    await until(() => xs.length === 4)
    await sql`select pg_terminate_backend(${ s1.state.pid })`
    await until(() => listens === 2)
    await sql.notify('test', 'b')
    await until(() => xs.length === 8)
    return ['1a2a1b2b', xs.join('')]
  } finally {
    await sql.end()
  }
})

t('listen and notify with weird name', async() => {
  const sql = postgres(options)
  const channel = 'wat-;.ø.§'
  let unlisten
  const result = await new Promise(async r => {
    unlisten = (await sql.listen(channel, r)).unlisten
    sql.notify(channel, 'works')
  })
  await unlisten()

  return [
    'works',
    result,
    sql.end()
  ]
})

t('listen and notify with upper case', async() => {
  const sql = postgres(options)
  const channel = 'withUpperChar'
  const result = await new Promise(async r => {
    await sql.listen(channel, r)
    sql.notify(channel, 'works')
  })

  return [
    'works',
    result,
    sql.end()
  ]
})

t('listen reconnects', async() => {
  const sql = postgres(options)
      , resolvers = {}
      , a = new Promise(r => resolvers.a = r)
      , b = new Promise(r => resolvers.b = r)

  let connects = 0

  const { state: { pid } } = await sql.listen(
    'test',
    x => x in resolvers && resolvers[x](),
    () => connects++
  )
  await sql.notify('test', 'a')
  await a
  await sql`select pg_terminate_backend(${ pid })`
  await until(() => connects === 2)
  await sql.notify('test', 'b')
  await b
  sql.end()
  return [connects, 2]
})

t('listen keeps retrying when a reconnect attempt fails', { timeout: 20 }, async() => {
  const admin = postgres({ ...options, user: 'postgres', pass: '', max: 1 })
  await admin`drop role if exists postgres_js_test_listen`
  await admin`create role postgres_js_test_listen login`
  const sql = postgres({ ...options, host: process.env.PGSOCKET || '/tmp', user: 'postgres_js_test_listen', pass: '', backoff: () => 0.1 })
      , xs = []

  let listens = 0
  try {
    await sql.listen('test', x => xs.push(x), () => listens++)
    await admin`alter role postgres_js_test_listen nologin`
    await admin`select pg_terminate_backend(pid) from pg_stat_activity where usename = 'postgres_js_test_listen'`
    await delay(500)
    await admin`alter role postgres_js_test_listen login`
    await until(() => listens === 2)
    await admin.notify('test', 'a')
    await until(() => xs.length === 1)
    return ['2 a', listens + ' ' + xs[0]]
  } finally {
    await sql.end()
    await admin`drop role postgres_js_test_listen`
    await admin.end()
  }
})

t('listen keeps retrying while a restarting server refuses connections', { timeout: 20 }, async() => {
  const sockets = new Set()
  let server = null
  const open = port => new Promise(r => {
    server = net.createServer(client => {
      const upstream = net.connect(options.port || 5432, options.host || 'localhost')
      sockets.add(client).add(upstream)
      client.pipe(upstream).pipe(client)
      const drop = () => (client.destroy(), upstream.destroy())
      client.on('error', drop).on('close', drop)
      upstream.on('error', drop).on('close', drop)
    }).listen(port, 'localhost', () => r(server.address().port))
  })
  const port = await open(0)
  const sql = postgres({ ...options, host: 'localhost', port, backoff: () => 0.1 })
      , xs = []

  let listens = 0
  await sql.listen('restart', x => xs.push(x), () => listens++)
  sockets.forEach(x => x.destroy())
  await new Promise(r => server.close(r))
  await delay(400)
  await open(port)
  await until(() => listens === 2)
  await sql.notify('restart', 'a')
  await until(() => xs.length === 1)
  const result = listens + ' ' + xs[0]
  await sql.end()
  sockets.forEach(x => x.destroy())
  server.close()
  return ['2 a', result]
})

t('losing a connection during relisten does not multiply attempts', { timeout: 10 }, async() => {
  const sockets = new Set()
  let dropListen = false
    , connections = 0
  const server = net.createServer(client => {
    connections++
    const upstream = net.connect(options.port || 5432, options.host || 'localhost')
    sockets.add(client).add(upstream)
    const drop = () => (client.destroy(), upstream.destroy())
    client.on('error', drop).on('close', drop)
    upstream.on('error', drop).on('close', drop)
    client.on('data', x => dropListen && x.includes('listen "') ? drop() : upstream.write(x))
    upstream.on('data', x => client.write(x))
  })
  const port = await new Promise(r => server.listen(0, 'localhost', () => r(server.address().port)))
  const sql = postgres({ ...options, host: 'localhost', port, backoff: () => 0.1 })
  let listens = 0

  await sql.listen('relisten', () => {}, () => listens++)
  connections = listens = 0
  dropListen = true
  sockets.forEach(x => x.destroy())
  await delay(500)
  const during = connections
  dropListen = false
  await until(() => listens >= 1)
  await delay(150)
  const result = listens
  await sql.end()
  sockets.forEach(x => x.destroy())
  await new Promise(r => server.close(r))
  return ['bounded 1', (during < 15 ? 'bounded' : during) + ' ' + result]
})

t('unlisten while the server refuses connections resolves', { timeout: 20 }, async() => {
  const sockets = new Set()
  const server = net.createServer(client => {
    const upstream = net.connect(options.port || 5432, options.host || 'localhost')
    sockets.add(client).add(upstream)
    client.pipe(upstream).pipe(client)
    const drop = () => (client.destroy(), upstream.destroy())
    client.on('error', drop).on('close', drop)
    upstream.on('error', drop).on('close', drop)
  })
  const port = await new Promise(r => server.listen(0, 'localhost', () => r(server.address().port)))
  const sql = postgres({ ...options, host: 'localhost', port, backoff: () => 0.1 })

  const { unlisten } = await sql.listen('refused', () => {})
  sockets.forEach(x => x.destroy())
  await new Promise(r => server.close(r))
  await delay(400)
  const result = await unlisten().then(() => 'resolved', error => error.code)
  await sql.end({ timeout: 0 })
  return ['resolved', result]
})

t('unlisten while the server answers connections with an error resolves and stops retrying', { timeout: 20 }, async() => {
  const sockets = new Set()
      , retries = new Set()
  let server = net.createServer(client => {
    const upstream = net.connect(options.port || 5432, options.host || 'localhost')
    sockets.add(client).add(upstream)
    client.pipe(upstream).pipe(client)
    const drop = () => (client.destroy(), upstream.destroy())
    client.on('error', drop).on('close', drop)
    upstream.on('error', drop).on('close', drop)
  })
  const port = await new Promise(r => server.listen(0, 'localhost', () => r(server.address().port)))
  const timers = {
    setImmediate,
    clearImmediate,
    now: () => performance.now(),
    setTimeout: (fn, ms) => {
      const x = setTimeout(() => (retries.delete(x), fn()), ms)
      ms === 30000 && retries.add(x)
      return x
    },
    clearTimeout: x => (retries.delete(x), clearTimeout(x))
  }
  const sql = postgres({ ...options, host: 'localhost', port, backoff: () => 30, timers })

  const { unlisten } = await sql.listen('starting', () => {})
  sockets.forEach(x => x.destroy())
  await new Promise(r => server.close(r))
  const fields = ['SFATAL', 'VFATAL', 'C57P03', 'Mthe database system is starting up'].map(x => x + '\0').join('') + '\0'
      , error = Buffer.concat([Buffer.from('E'), Buffer.alloc(4), Buffer.from(fields)])
  error.writeInt32BE(error.length - 1, 1)
  server = net.createServer(client => client.on('data', x =>
    x.length === 8 && x.readInt32BE(4) === 80877103 ? client.write('N') : client.end(error)
  ))
  await new Promise(r => server.listen(port, 'localhost', r))
  await until(() => retries.size === 1)
  const result = await unlisten().then(() => 'resolved', error => error.code)
  await sql.end({ timeout: 0 })
  server.close()
  return ['resolved 0', result + ' ' + retries.size]
})

t('unlisten while the listener reconnects unlistens once the listen is back', { timeout: 20 }, async() => {
  const sockets = new Set()
  let sent = ''
    , slow = false
  const server = net.createServer(client => {
    const upstream = net.connect(options.port || 5432, options.host || 'localhost')
    sockets.add(client).add(upstream)
    setTimeout(() => {
      client.on('data', x => sent += x.toString('latin1'))
      client.pipe(upstream).pipe(client)
    }, slow ? 300 : 0)
    const drop = () => (client.destroy(), upstream.destroy())
    client.on('error', drop).on('close', drop)
    upstream.on('error', drop).on('close', drop)
  })
  const port = await new Promise(r => server.listen(0, 'localhost', () => r(server.address().port)))
  const sql = postgres({ ...options, host: 'localhost', port, backoff: () => 0.1 })

  const { unlisten } = await sql.listen('rejoining', () => {})
  slow = true
  sockets.forEach(x => x.destroy())
  await delay(100)
  await unlisten()
  await until(() => sent.includes('unlisten "rejoining"'))
  await sql.end({ timeout: 0 })
  server.close()
  const unlistens = sent.split('unlisten "rejoining"').length - 1
  return ['2 1', (sent.split('listen "rejoining"').length - 1 - unlistens) + ' ' + unlistens]
})

function proxy(slow) {
  const sockets = new Set()
  const server = net.createServer(client => {
    const upstream = net.connect(options.port || 5432, options.host || 'localhost')
    sockets.add(client).add(upstream)
    setTimeout(() => client.pipe(upstream).pipe(client), slow ? slow() : 0)
    const drop = () => (client.destroy(), upstream.destroy())
    client.on('error', drop).on('close', drop)
    upstream.on('error', drop).on('close', drop)
  })
  return { server, sockets, drop: () => sockets.forEach(x => x.destroy()) }
}

t('listen onerror gets the lost connection and each failed attempt to listen again (#1367)', { timeout: 10 }, async() => {
  const { server, drop } = proxy()
  const port = await new Promise(r => server.listen(0, 'localhost', () => r(server.address().port)))
  const sql = postgres({ ...options, host: 'localhost', port, backoff: () => 0.1 })
  const errors = []
  let listens = 0

  await sql.listen('lost', () => {}, () => listens++, error => errors.push(error.code))
  const closed = new Promise(r => server.close(r))
  drop()
  await closed
  await until(() => errors.length >= 3)
  server.listen(port, 'localhost')
  await until(() => listens === 2)
  await sql.end()
  server.close()
  return ['ECONNREFUSED ECONNREFUSED', errors.slice(1, 3).join(' ')]
})

t('A listener joining while the channel is listened to again gets onlisten once (#1368)', { timeout: 10 }, async() => {
  let slow = false
  const { server, drop } = proxy(() => slow ? 300 : 0)
  const port = await new Promise(r => server.listen(0, 'localhost', () => r(server.address().port)))
  const sql = postgres({ ...options, host: 'localhost', port, backoff: () => 0.1 })
  let first = 0
    , second = 0

  await sql.listen('joining', () => {}, () => first++)
  slow = true
  drop()
  await delay(100)
  await sql.listen('joining', () => {}, () => second++)
  await delay(100)
  await sql.end()
  server.close()
  return ['2 1', first + ' ' + second]
})

t('listen result reports correct connection state after reconnection', async() => {
  const sql = postgres(options)
      , xs = []

  const result = await sql.listen('test', x => xs.push(x))
  const initialPid = result.state.pid
  await sql.notify('test', 'a')
  await sql`select pg_terminate_backend(${ initialPid })`
  await until(() => result.state.pid && result.state.pid !== initialPid)
  sql.end()

  return [result.state.pid !== initialPid, true]
})

t('unlisten removes subscription', async() => {
  const sql = postgres(options)
      , xs = []

  const { unlisten } = await sql.listen('test', x => xs.push(x))
  await sql.notify('test', 'a')
  await until(() => xs.length === 1)
  await unlisten()
  await sql.notify('test', 'b')
  await delay(50)
  sql.end()

  return ['a', xs.join('')]
})

t('listen after unlisten', async() => {
  const sql = postgres(options)
      , xs = []

  const { unlisten } = await sql.listen('test', x => xs.push(x))
  await sql.notify('test', 'a')
  await until(() => xs.length === 1)
  await unlisten()
  await sql.notify('test', 'b')
  await delay(50)
  await sql.listen('test', x => xs.push(x))
  await sql.notify('test', 'c')
  await until(() => xs.length === 2)
  sql.end()

  return ['ac', xs.join('')]
})

t('multiple listeners and unlisten one', async() => {
  const sql = postgres(options)
      , xs = []

  await sql.listen('test', x => xs.push('1', x))
  const s2 = await sql.listen('test', x => xs.push('2', x))
  await sql.notify('test', 'a')
  await until(() => xs.length === 4)
  await s2.unlisten()
  await sql.notify('test', 'b')
  await until(() => xs.length === 6)
  await delay(50)
  sql.end()

  return ['1a2a1b', xs.join('')]
})

t('Listen after the last unlisten uses the same connection (#1298)', async() => {
  const sql = postgres(options)
  const first = await sql.listen('test', () => {})
  await first.unlisten()
  const second = await sql.listen('test', () => {})
  await second.unlisten()
  return [true, first.state.pid === second.state.pid, await sql.end()]
})

t('Original listen handles unsubscribe after a reconnect', async() => {
  const sql = postgres(options)
      , xs = []
      , arrivals = {}
      , a = new Promise(r => arrivals.a = r)
      , b = new Promise(r => arrivals.b = r)
      , c = new Promise(r => arrivals.c = r)
  let registrations = 0
    , reconnect

  const reconnected = new Promise(r => reconnect = r)

  try {
    const s1 = await sql.listen('test', x => xs.push('1', x), () => ++registrations === 2 && reconnect())
    const s2 = await sql.listen('test', x => (xs.push('2', x), arrivals[x]()))
    await sql.notify('test', 'a')
    await a
    await sql`select pg_terminate_backend(${ s1.state.pid })`
    await reconnected
    await sql.notify('test', 'b')
    await b
    await s1.unlisten()
    await sql.notify('test', 'c')
    await c
    await s2.unlisten()
    const [{ available }] = await sql`select 1 as available`
    const [{ retained }] = await sql`
      select count(*)::int as retained from pg_stat_activity
      where pid = ${ s2.state.pid } and query ilike 'listen %'
    `
    return ['1a2a1b2b2c:1:0', xs.join('') + ':' + available + ':' + retained]
  } finally {
    await sql.end()
  }
})

t('Unlisten while reconnecting keeps only the other listener', async() => {
  const sql = postgres(options)
      , callbacks = []
  let released
    , received
    , first = 0
    , second = 0

  const unlistened = new Promise(r => released = r)
      , arrived = new Promise(r => received = r)

  try {
    await sql.listen('test', () => (callbacks.push('first'), received()), () => ++first === 2 && b.unlisten().then(released))
    const b = await sql.listen('test', () => callbacks.push('second'), () => second++)
    await sql`select pg_terminate_backend(${ b.state.pid })`
    await unlistened
    await sql.notify('test', 'after')
    await arrived
    return ['first:1', callbacks.join(',') + ':' + second]
  } finally {
    await sql.end()
  }
})

t('A listener that throws keeps its connection and gets the next notification', async() => {
  const sql = postgres(options)
  const got = []
  let onlisten = 0
  await sql.listen('throwing', x => {
    got.push(x)
    if (x === 'throw')
      throw new Error('listener throws')
  }, () => onlisten++)
  await sql.notify('throwing', 'throw')
  await until(() => got.length === 1)
  await sql.notify('throwing', 'after')
  await until(() => got.length === 2)
  return ['1 throw,after', onlisten + ' ' + got.join(), await sql.end()]
})

t('A listener that throws does not keep a notification from the other listeners', async() => {
  const sql = postgres(options)
  const got = []
  await sql.listen('throwing_first', () => { throw new Error('listener throws') })
  await sql.listen('throwing_first', x => got.push(x))
  await sql.notify('throwing_first', 'a')
  await sql.notify('throwing_first', 'b')
  await delay(200)
  return ['a,b', got.join(), await sql.end()]
})

t('unlisten after end resolves without a query', async() => {
  const sql = postgres(options)
  const { unlisten } = await sql.listen('after_end', () => {})
  await sql.end()
  return ['done', await unlisten().then(() => 'done')]
})
