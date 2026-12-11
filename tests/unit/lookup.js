import net from 'node:net'
import postgres from '../../src/index.js'
import { t } from '../test.js'

// A lazy type lookup with no idle connection opens a socket that the pool does not track.
// end({ timeout: 0 }) must destroy that socket; otherwise it keeps the process alive (#1397).

t('end({ timeout: 0 }) closes a hung type-lookup connection (#1397)', async() => {
  const fake = await listen(true)
  const sql = client(fake.port)
  let result = 'missing'
  try {
    const query = sql`select 1 as states`.then(() => 'resolved', error => error.code)
    const saw = await waitFor(() => fake.lookups > 0, 1000)
    await sql.end({ timeout: 0 })
    const left = await waitFor(() => fake.open.size === 0, 300).then(() => fake.open.size, () => fake.open.size)
    result = [await query, saw ? fake.lookups : 0, left].join(' ')
  } finally {
    fake.close()
  }
  return ['CONNECTION_DESTROYED 1 0', result]
})

t('a finished lazy type lookup closes its connection (#1397)', async() => {
  const fake = await listen(false)
  const sql = client(fake.port)
  let result = 'missing'
  try {
    const rows = await sql`select 1 as states`
    await sql.end()
    await waitFor(() => fake.open.size === 0, 300)
    result = [rows[0] && rows[0].states, fake.lookups, fake.open.size].join(' ')
  } finally {
    fake.close()
  }
  return ['1 1 0', result]
})

function client(port) {
  return postgres({
    host: '127.0.0.1',
    port,
    user: 'u',
    database: 'db',
    max: 1,
    max_lifetime: 0,
    idle_timeout: 0,
    connect_timeout: 2,
    fetch_types: true,
    onnotice: () => {}
  })
}

function listen(holdLookup) {
  const open = new Set()
  const fake = { open, lookups: 0, port: 0, close() {} }
  const server = net.createServer(socket => {
    open.add(socket)
    socket.on('close', () => open.delete(socket))
    socket.on('error', () => {})
    let buf = Buffer.alloc(0)
    let started = false
    socket.on('data', chunk => {
      buf = Buffer.concat([buf, chunk])
      for (;;) {
        const header = started ? 1 : 0
        if (buf.length < header + 4)
          return
        const length = buf.readInt32BE(header) + header
        if (buf.length < length)
          return
        const message = buf.subarray(0, length)
        buf = buf.subarray(length)
        if (!started) {
          const code = message.length >= 8 ? message.readInt32BE(4) : 0
          if (code === 80877103) {
            socket.write('N')
          } else {
            started = true
            socket.write(startup())
          }
        } else if (message[0] === 88) {
          socket.end()
        } else if (message[0] === 81 && message.toString('utf8').includes('pg_catalog.pg_type')) {
          fake.lookups++
          holdLookup || socket.write(emptyTypes())
        } else if (message[0] === 83) {
          socket.write(holdLookup ? described() : describedResult())
        }
      }
    })
  })
  fake.close = () => {
    for (const socket of open)
      socket.destroy()
    server.close()
  }
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      fake.port = server.address().port
      resolve(fake)
    })
  })
}

function waitFor(fn, ms) {
  const until = Date.now() + ms
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (fn())
        return resolve(true)
      if (Date.now() >= until)
        return reject(new Error('timed out'))
      setTimeout(tick, 10)
    }
    tick()
  })
}

function startup() {
  return Buffer.concat([
    msg('R', i32(0)),
    msg('S', str('server_version'), str('16.0')),
    msg('S', str('client_encoding'), str('UTF8')),
    msg('S', str('integer_datetimes'), str('on')),
    msg('K', i32(1), i32(1)),
    msg('Z', Buffer.from('I'))
  ])
}

function described() {
  return Buffer.concat([
    msg('1'),
    msg('t', i16(0)),
    row(20000)
  ])
}

function describedResult() {
  const value = Buffer.from('1')
  return Buffer.concat([
    described(),
    msg('2'),
    msg('D', i16(1), i32(value.length), value),
    msg('C', str('SELECT 1')),
    msg('Z', Buffer.from('I'))
  ])
}

function emptyTypes() {
  return Buffer.concat([
    msg('T', i16(5),
      column('oid', 23),
      column('element', 23),
      column('delimiter', 18),
      column('base', 23),
      column('kind', 18)
    ),
    msg('C', str('SELECT 0')),
    msg('Z', Buffer.from('I'))
  ])
}

function row(oid) {
  return msg('T', i16(1), column('states', oid))
}

function column(name, type) {
  return Buffer.concat([str(name), i32(0), i16(0), i32(type), i16(-1), i32(-1), i16(0)])
}

function str(x) {
  return Buffer.from(x + '\0')
}

function i16(x) {
  const b = Buffer.alloc(2)
  b.writeInt16BE(x)
  return b
}

function i32(x) {
  const b = Buffer.alloc(4)
  b.writeInt32BE(x)
  return b
}

function msg(type, ...parts) {
  const body = Buffer.concat(parts)
  return Buffer.concat([Buffer.from(type), i32(body.length + 4), body])
}
