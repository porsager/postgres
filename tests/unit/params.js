import net from 'net'
import { t } from '../test.js'
import postgres from '../../src/index.js'

// A server that types a parameter by its declared oid, or else by the cast in the query, and keeps what was bound
async function connect(bound) {
  const message = (type, body = Buffer.alloc(0)) => {
    const head = Buffer.alloc(5)
    head.write(type, 0)
    head.writeInt32BE(body.length + 4, 1)
    return Buffer.concat([head, body])
  }
  const casts = { text: 25, boolean: 16, timestamptz: 1184 }
  const server = net.createServer(socket => {
    let input = Buffer.alloc(0)
      , started = false
      , oid = 0

    socket.on('error', () => {})
    socket.on('data', data => {
      input = Buffer.concat([input, data])
      if (!started) {
        if (input.length < 4 || input.length < input.readInt32BE(0))
          return

        input = input.subarray(input.readInt32BE(0))
        started = true
        socket.write(Buffer.concat([
          message('R', Buffer.from([0, 0, 0, 0])),
          message('S', Buffer.from('server_version\x0016.0\x00')),
          message('S', Buffer.from('client_encoding\x00UTF8\x00')),
          message('S', Buffer.from('integer_datetimes\x00on\x00')),
          message('Z', Buffer.from('I'))
        ]))
      }

      while (input.length >= 5 && input.length > input.readInt32BE(1)) {
        const type = String.fromCharCode(input[0])
            , body = input.subarray(5, input.readInt32BE(1) + 1)

        input = input.subarray(body.length + 5)
        if (type === 'P') {
          const text = body.indexOf(0) + 1
              , end = body.indexOf(0, text)
          oid = (body.readUInt16BE(end + 1) && body.readUInt32BE(end + 3))
            || casts[/::(\w+)/.exec(body.toString('utf8', text, end))[1]]
          socket.write(message('1'))
        } else if (type === 'D' && body[0] === 83) {
          const params = Buffer.alloc(6)
          params.writeUInt16BE(1, 0)
          params.writeUInt32BE(oid, 2)
          socket.write(Buffer.concat([message('t', params), message('n')]))
        } else if (type === 'B') {
          let i = body.indexOf(0, body.indexOf(0) + 1) + 1
          i += 2 + body.readUInt16BE(i) * 2 + 2
          bound.push(body.toString('utf8', i + 4, i + 4 + body.readInt32BE(i)))
          socket.write(message('2'))
        } else if (type === 'E') {
          socket.write(message('C', Buffer.from('SELECT 0\x00')))
        } else if (type === 'S') {
          socket.write(message('Z', Buffer.from('I')))
        }
      }
    })
  })

  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const sql = postgres({
    host: '127.0.0.1', port: server.address().port, max: 1, fetch_types: false, prepare: false, infer: true
  })

  return { sql, end: () => sql.end({ timeout: 0 }).then(() => server.close()) }
}

t('An unprepared number cast to text stays the same after a Date', async() => {
  const bound = []
      , { sql, end } = await connect(bound)

  for (const x of [123, new Date(0), 123])
    await sql`select ${ x }::text`

  await end()
  return ['123,123', [bound[0], bound[2]].join()]
})

t('An unprepared number cast to boolean is bound the same way twice', async() => {
  const bound = []
      , { sql, end } = await connect(bound)

  for (const x of [1, 1])
    await sql`select ${ x }::boolean`

  await end()
  return [bound[0], bound[1]]
})

t('An unprepared number for a timestamptz is still epoch milliseconds after a Date', async() => {
  const bound = []
      , { sql, end } = await connect(bound)

  for (const x of [new Date(0), 0])
    await sql`select ${ x }::timestamptz`

  await end()
  return [bound[0], bound[1]]
})
