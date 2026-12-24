import net from 'net'
import { t } from './test.js'
import { postgres, login, login_md5, login_scram } from './setup.js'
import { open } from '../src/startup.js'
import { Query, Frames } from '../src/protocol.js'

const base = {
  host: ['localhost'],
  port: [5432],
  database: 'postgres_js_test',
  connect_timeout: 3,
  timers: { setTimeout, clearTimeout },
  ...login
}

const session = async options => {
  const ready = await open({ ...base, ...options })
  ready.socket.end()
  return ready
}

const server = fn => new Promise(r => {
  const x = net.createServer(fn).listen(0, 'localhost', () => r(x))
})

t('Startup reaches ReadyForQuery', async() => {
  const { status, backend, parameters, rest } = await session()
  return ['I,true,UTF8,0', [status, backend.pid > 0, parameters.client_encoding, rest.length].join()]
})

t('Startup with md5', async() => ['I', (await session(login_md5)).status])

t('Startup with SCRAM', async() => ['I', (await session(login_scram)).status])

t('Startup with a wrong SCRAM password', async() =>
  ['28P01', await session({ ...login_scram, pass: 'nope' }).catch(e => e.code)]
)

t('Startup with ssl: require', async() => ['I', (await session({ ssl: 'require' })).status])

t('Startup with ssl: prefer', async() => ['I', (await session({ ssl: 'prefer' })).status])

t('Startup rejects with the server error', async() => {
  const error = await session({ database: 'nope' }).catch(e => e)
  return ['PostgresError,FATAL', error.name + ',' + error.severity]
})

t('Startup rejects with the socket error', async() =>
  ['ECONNREFUSED', await session({ port: [1] }).catch(e => e.code)]
)

t('Startup tries the next host', async() =>
  ['I', (await session({ host: ['localhost', 'localhost'], port: [1, 5432] })).status]
)

t('Startup rejects after connect_timeout', async() => {
  const x = await server(() => {})
  const start = Date.now()
  const code = await session({ port: [x.address().port], connect_timeout: 0.2 }).catch(e => e.code)
  x.close()
  return ['CONNECT_TIMEOUT,true', code + ',' + (Date.now() - start < 1000)]
})

t('Startup rejects on a clean close', async() => {
  const x = await server(socket => socket.end())
  const code = await session({ port: [x.address().port] }).catch(e => e.code)
  x.close()
  return ['CONNECTION_CLOSED', code]
})

t('Startup with target_session_attrs read-write', async() =>
  ['I', (await session({ target_session_attrs: 'read-write' })).status]
)

t('Startup with target_session_attrs standby and no standby', async() =>
  ['CONNECTION_DESTROYED', await session({ target_session_attrs: 'standby' }).catch(e => e.code)]
)

t('Cancel reaches the backend', async() => {
  const ready = await open(base)
      , types = []
      , frames = Frames(type => types.push(String.fromCharCode(type)))
  ready.socket.ondata = x => frames.push(x)
  ready.socket.resume()
  ready.socket.write(Query('select pg_sleep(5)'))
  await new Promise(r => setTimeout(r, 100))
  await ready.cancel()
  await new Promise(r => setTimeout(r, 100))
  ready.socket.end()
  return ['TEZ', types.join('')]
})

const message = (type, body) => {
  const head = Buffer.alloc(5)
  head[0] = type.charCodeAt(0)
  head.writeInt32BE(body.length + 4, 1)
  return Buffer.concat([head, body])
}

const int32 = x => {
  const b = Buffer.alloc(4)
  b.writeInt32BE(x)
  return b
}

const fake = respond => server(socket => {
  let buffer = Buffer.alloc(0)
    , started = false
  socket.on('error', () => {})
  socket.on('data', data => {
    buffer = Buffer.concat([buffer, data])
    while (started ? one() : first());
  })

  function first() {
    if (buffer.length < 8 || buffer.length < buffer.readInt32BE(0))
      return false

    const code = buffer.readInt32BE(4)
    buffer = buffer.subarray(buffer.readInt32BE(0))
    code === 80877103
      ? socket.write('N')
      : (started = true, respond(socket, 'startup'))
    return true
  }

  function one() {
    if (buffer.length < 5 || buffer.length < buffer.readInt32BE(1) + 1)
      return false

    const type = String.fromCharCode(buffer[0])
        , body = buffer.subarray(5, buffer.readInt32BE(1) + 1)
    buffer = buffer.subarray(buffer.readInt32BE(1) + 1)
    respond(socket, type, body)
    return true
  }
})

const ready = Buffer.concat([message('K', Buffer.concat([int32(1), int32(2)])), message('Z', Buffer.from('I'))])

t('Startup rejects a server that is ready before it accepted the authentication', async() => {
  const x = await fake((socket, type) => {
    type === 'startup' && socket.write(message('R', Buffer.concat([int32(10), Buffer.from('SCRAM-SHA-256\0\0')])))
    type === 'p' && socket.write(ready)
  })
  const code = await session({ port: [x.address().port], user: 'u', pass: 'p' }).catch(e => e.code)
  x.close()
  return ['AUTHENTICATION_INCOMPLETE', code]
})

t('Startup rejects a server that sends ReadyForQuery without any authentication', async() => {
  const x = await fake((socket, type) => type === 'startup' && socket.write(ready))
  const code = await session({ port: [x.address().port] }).catch(e => e.code)
  x.close()
  return ['AUTHENTICATION_INCOMPLETE', code]
})

t('Startup with a throwing onnotice still connects', async() => {
  const notice = message('N', Buffer.from('SNOTICE\0Mhello\0\0'))
  const x = await fake((socket, type) => type === 'startup' && socket.write(Buffer.concat([message('R', int32(0)), notice, ready])))
  const status = await session({ port: [x.address().port], onnotice: () => { throw new Error('nope') } }).then(x => x.status, e => e.message)
  x.close()
  return ['I', status]
})

t('Startup keeps reading the socket and holds what arrives before the connection takes it (#1346)', async() => {
  const late = message('A', Buffer.concat([int32(1), Buffer.from('channel\0payload\0')]))
  const x = await fake((socket, type) => {
    type === 'startup' && socket.write(Buffer.concat([message('R', int32(0)), ready]))
    type === 'startup' && setTimeout(() => socket.write(late), 20)
  })
  const handed = await open({ ...base, port: [x.address().port] })
  await new Promise(r => setTimeout(r, 100))
  const paused = handed.socket.raw.isPaused()
      , rest = handed.rest
  handed.socket.end()
  x.close()
  return ['false ' + late.toString('hex'), paused + ' ' + rest.toString('hex')]
})

t('Startup destroys a TCP connection still in progress when connect_timeout passes', async() => {
  const connect = net.connect
      , sockets = []
  net.connect = (...xs) => {
    const socket = connect(...xs)
    sockets.push(socket)
    return socket
  }
  const code = await session({ host: ['10.255.255.1'], port: [5432], connect_timeout: 0.2 }).catch(e => e.code)
  net.connect = connect
  return ['CONNECT_TIMEOUT 1 true', code + ' ' + sockets.length + ' ' + sockets.every(x => x.destroyed)]
})

const refused = async(auth, options) => {
  const x = await fake((socket, type) => {
    type === 'startup' && socket.write(message('R', auth))
    type === 'p' && socket.write(message('R', Buffer.concat([int32(11), Buffer.from('r=other,s=c2FsdA==,i=4096')])))
  })
  const code = await session({ port: [x.address().port], user: 'u', pass: 'p', ...options }).catch(e => e.code)
  x.close()
  return code
}

t('Startup rejects an authentication type it does not implement', async() =>
  ['AUTH_TYPE_NOT_IMPLEMENTED', await refused(int32(7))]
)

t('Startup rejects SASL without SCRAM-SHA-256', async() =>
  ['SASL_MECHANISM_NOT_SUPPORTED', await refused(Buffer.concat([int32(10), Buffer.from('SCRAM-SHA-256-PLUS\0\0')]))]
)

t('Startup rejects a SCRAM server nonce that does not extend the client nonce', async() =>
  ['SASL_NONCE_MISMATCH', await refused(Buffer.concat([int32(10), Buffer.from('SCRAM-SHA-256\0\0')]))]
)

const scram = (iterations, salt, onresponse) => fake((socket, type, body) => {
  type === 'startup' && socket.write(message('R', Buffer.concat([int32(10), Buffer.from('SCRAM-SHA-256\0\0')])))
  if (type !== 'p')
    return

  if (!body.includes('n=*,r='))
    return onresponse ? onresponse(socket, true) : socket.destroy()

  onresponse && onresponse(socket)
  socket.write(message('R', Buffer.concat([
    int32(11),
    Buffer.from('r=' + body.toString().split('r=')[1] + 'x,s=' + salt + ',i=' + iterations)
  ])))
})

t('Startup rejects a SCRAM iteration count Postgres would not send', async() => {
  const codes = []
  for (const i of ['0', '-1', '', 'x', '4096x', ' 4096', '1e4', '0x10', '2147483648', '99999999999']) {
    const x = await scram(i, 'c2FsdA==')
    codes.push(await session({ port: [x.address().port], user: 'u', pass: 'p' }).catch(e => e.code))
    x.close()
  }
  return [Array(10).fill('PROTOCOL_ERROR').join(), codes.join()]
})

t('Startup derives the SCRAM key without blocking the event loop', async() => {
  let sent
    , took
    , gap = 0
    , last = performance.now()
  const timer = setInterval(() => (gap = Math.max(gap, performance.now() - last), last = performance.now()), 5)
  const x = await scram(5000000, Buffer.from(String(Math.random())).toString('base64'), (socket, done) =>
    done ? (took = performance.now() - sent, socket.destroy()) : (sent = performance.now(), gap = 0, last = sent)
  )
  await session({ port: [x.address().port], user: 'u', pass: 'p' }).catch(() => {})
  clearInterval(timer)
  x.close()
  return ['true true', (took > 200) + ' ' + (gap < took / 4)]
})

t('Startup refuses SASL messages out of order without sending a proof', async() => {
  const sasl = Buffer.concat([int32(10), Buffer.from('SCRAM-SHA-256\0\0')])
      , first = 'r=undefinedx,s=c2FsdA==,i=4096'
      , results = []

  for (const [options, script] of [
    [{ channel_binding: 'require' }, { startup: [11, first] }],
    [{ require_auth: 'scram-sha-256' }, { startup: [11, first] }],
    [{}, { startup: [11, first] }],
    [{}, { startup: [10], initial: [10] }],
    [{}, { startup: [10], initial: [11], response: [11] }]
  ]) {
    let proof = false
    const x = await fake((socket, type, body) => {
      const step = type === 'startup' ? 'startup'
        : body.includes('n=*,r=') ? 'initial'
        : 'response'
      step === 'response' && (proof = String(body).includes(',p='))
      const [code, text] = script[step] || []
      if (!code)
        return socket.destroy()

      const nonce = step === 'initial' && String(body).split('r=')[1]
      socket.write(message('R', code === 10 ? sasl : Buffer.concat([
        int32(code),
        Buffer.from(text || 'r=' + nonce + 'x,s=c2FsdA==,i=4096')
      ])))
    })
    const code = await session({ port: [x.address().port], user: 'u', pass: 'p', ...options }).catch(e => e.code)
    results.push(code + (script.response || !proof ? '' : ' with proof'))
    x.close()
  }

  return [Array(5).fill('PROTOCOL_ERROR').join(), results.join()]
})

t('Startup with ssl: require rejects a server without SSL', async() =>
  ['SSL_NOT_SUPPORTED', await refused(int32(0), { ssl: 'require' })]
)

t('Startup asks the server for its state when it does not report it, for target_session_attrs', async() => {
  const row = x => message('D', Buffer.concat([Buffer.from([0, 1]), int32(x.length), Buffer.from(x)]))
  const x = await fake((socket, type) => {
    type === 'startup' && socket.write(Buffer.concat([message('R', int32(0)), ready]))
    type === 'Q' && socket.write(Buffer.concat([row('on'), row('t'), message('Z', Buffer.from('I'))]))
  })
  const { attributes } = await session({ port: [x.address().port], target_session_attrs: 'standby' })
  x.close()
  return ['true true', attributes.readOnly + ' ' + attributes.standby]
})

t('Startup accepts the servers libpq accepts for each target_session_attrs, reported or asked', async() => {
  const row = x => message('D', Buffer.concat([Buffer.from([0, 1]), int32(x.length), Buffer.from(x)]))
      , parameter = (name, on) => message('S', Buffer.from(name + '\0' + (on ? 'on' : 'off') + '\0'))
      , servers = [['primary', false, false], ['read-only primary', true, false], ['standby', false, true], ['read-only standby', true, true]]
      , libpq = [
        [null, 'primary,read-only primary,standby,read-only standby'],
        ['read-write', 'primary'],
        ['read-only', 'read-only primary,standby,read-only standby'],
        ['primary', 'primary,read-only primary'],
        ['standby', 'standby,read-only standby'],
        ['prefer-standby', 'primary,read-only primary,standby,read-only standby']
      ]
      , accepted = []

  for (const reported of [true, false]) {
    for (const [want] of libpq) {
      const names = []
      for (const [name, readOnly, standby] of servers) {
        const x = await fake((socket, type) => {
          type === 'startup' && socket.write(Buffer.concat([
            message('R', int32(0)),
            ...(reported ? [parameter('default_transaction_read_only', readOnly), parameter('in_hot_standby', standby)] : []),
            ready
          ]))
          type === 'Q' && socket.write(Buffer.concat([row(readOnly || standby ? 'on' : 'off'), row(standby ? 't' : 'f'), message('Z', Buffer.from('I'))]))
        })
        await session({ port: [x.address().port], target_session_attrs: want }).then(() => names.push(name), () => {})
        x.close()
      }
      accepted.push((reported ? 'reported ' : 'asked ') + want + ': ' + names.join())
    }
  }

  return [
    ['reported ', 'asked '].flatMap(x => libpq.map(([want, names]) => x + want + ': ' + names)).join('\n'),
    accepted.join('\n')
  ]
})

t('Startup reads the password file as libpq does, and ignores what it can not use', async() => {
  const fs = await import('fs')
      , os = await import('os')
      , path = await import('path')
      , dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pgpass-'))
      , file = path.join(dir, 'pgpass')
      , sent = []
  const x = await fake((socket, type, body) => {
    type === 'startup' && socket.write(message('R', int32(3)))
    type === 'p' && (sent.push(body.toString('utf8', 0, body.length - 1)), socket.write(Buffer.concat([message('R', int32(0)), ready])))
  })
  const port = x.address().port
      , login = passfile => session({ host: ['localhost'], port: [port], user: 'u', database: 'db', pass: undefined, passfile })
  fs.writeFileSync(file, [
    '# localhost:*:*:u:comment',
    'localhost:*:*',
    'localhost:' + port + ':other:u:wrong',
    'localhost:' + port + ':db:u:a\\:b\\\\c:d'
  ].join('\n'))
  fs.chmodSync(file, 0o600)
  await login(file)
  await login(dir)
  await login(path.join(dir, 'missing'))
  await login(null)
  x.close()
  fs.rmSync(dir, { recursive: true, force: true })
  return [JSON.stringify(['a:b\\c:d', '', '', '']), JSON.stringify(sent)]
})

t('A message the client does not support rejects the query with MESSAGE_NOT_SUPPORTED', async() => {
  const x = await fake((socket, type) => {
    type === 'startup' && socket.write(Buffer.concat([message('R', int32(0)), ready]))
    type === 'Q' && socket.write(Buffer.concat([message('V', int32(0)), message('Z', Buffer.from('I'))]))
  })
  const sql = postgres({ host: 'localhost', port: x.address().port, user: 'u', fetch_types: false, max: 1 })
  const error = await sql.unsafe('select 1').catch(e => e.code + ' ' + e.name)
  await sql.end({ timeout: 0 })
  x.close()
  return ['MESSAGE_NOT_SUPPORTED FunctionCallResponse', error]
})

t('Startup with SCRAM-SHA-256-PLUS over TLS when channel_binding is require', async() =>
  ['I', (await session({ ...login_scram, ssl: 'require', channel_binding: 'require' })).status]
)

t('channel_binding: require rejects a connection without TLS, or authenticated without SCRAM', async() => [
  'CHANNEL_BINDING_REQUIRED CHANNEL_BINDING_REQUIRED',
  [
    await session({ ...login_scram, channel_binding: 'require' }).catch(e => e.code),
    await session({ ...login_md5, ssl: 'require', channel_binding: 'require' }).catch(e => e.code)
  ].join(' ')
])

t('channel_binding: disable and prefer connect over TLS and without it', async() => {
  const statuses = []
  for (const channel_binding of ['disable', 'prefer']) {
    for (const ssl of [false, 'require'])
      statuses.push((await session({ ...login_scram, ssl, channel_binding })).status)
  }
  return ['I,I,I,I', statuses.join()]
})

const header = (type, length) => {
  const x = Buffer.alloc(5)
  x[0] = type.charCodeAt(0)
  x.writeInt32BE(length, 1)
  return x
}

t('A message with an invalid length during startup rejects with PROTOCOL_ERROR', async() => {
  const codes = []
  for (const length of [-1, 0, 3, 0x40000001]) {
    const x = await fake((socket, type) => type === 'startup' && socket.write(Buffer.concat([header('R', length), Buffer.alloc(8)])))
    codes.push(await session({ port: [x.address().port] }).catch(e => e.code))
    x.close()
  }
  return ['PROTOCOL_ERROR,PROTOCOL_ERROR,PROTOCOL_ERROR,PROTOCOL_ERROR', codes.join()]
})

t('A message with an invalid length after startup rejects the query and closes the connection', async() => {
  const x = await fake((socket, type) => {
    type === 'startup' && socket.write(Buffer.concat([message('R', int32(0)), ready]))
    type === 'Q' && socket.write(Buffer.concat([header('Z', -1), Buffer.alloc(8)]))
  })
  const sql = postgres({ host: 'localhost', port: x.address().port, user: 'u', fetch_types: false, max: 1 })
  const error = await sql.unsafe('select 1').catch(e => e.code + ' ' + (e.cause && e.cause.code))
  await sql.end({ timeout: 0 })
  x.close()
  return [true, /PROTOCOL_ERROR/.test(error)]
})

t('require_auth: scram-sha-256 signs in with SCRAM, and refuses MD5 and trust', async() => [
  'I|AUTH_METHOD_REFUSED: authentication method requirement "scram-sha-256" failed: server requested a hashed password|AUTH_METHOD_REFUSED: authentication method requirement "scram-sha-256" failed: server did not complete authentication',
  [
    (await session({ ...login_scram, require_auth: 'scram-sha-256' })).status,
    await session({ ...login_md5, require_auth: 'scram-sha-256' }).catch(e => e.message),
    await session({ require_auth: 'scram-sha-256' }).catch(e => e.message)
  ].join('|')
])

t('require_auth with ! allows all but the methods listed', async() => [
  'I I AUTH_METHOD_REFUSED',
  [
    (await session({ ...login_md5, require_auth: '!password' })).status,
    (await session({ require_auth: '!password,!md5' })).status,
    await session({ ...login_md5, require_auth: '!md5' }).catch(e => e.code)
  ].join(' ')
])

t('require_auth sends no password when the server asks for a method it does not allow', async() => {
  const received = []
      , codes = []
  for (const kind of [3, 5]) {
    const x = await fake((socket, type) => {
      type === 'startup' && socket.write(message('R', Buffer.concat([int32(kind), Buffer.alloc(kind === 5 ? 4 : 0)])))
      type === 'p' && received.push(kind)
    })
    codes.push(await session({ port: [x.address().port], user: 'u', pass: 'secret', require_auth: 'scram-sha-256' }).catch(e => e.code))
    x.close()
  }
  return ['AUTH_METHOD_REFUSED,AUTH_METHOD_REFUSED 0', codes.join() + ' ' + received.length]
})

t('channel_binding: require sends no password when the server asks for cleartext or MD5', async() => {
  const received = []
      , codes = []
  for (const kind of [3, 5]) {
    const x = await fake((socket, type) => {
      type === 'startup' && socket.write(message('R', Buffer.concat([int32(kind), Buffer.alloc(kind === 5 ? 4 : 0)])))
      type === 'p' && received.push(kind)
    })
    codes.push(await session({ port: [x.address().port], user: 'u', pass: 'secret', channel_binding: 'require' }).catch(e => e.code))
    x.close()
  }
  return ['CHANNEL_BINDING_REQUIRED,CHANNEL_BINDING_REQUIRED 0', codes.join() + ' ' + received.length]
})
