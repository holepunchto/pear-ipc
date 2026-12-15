'use strict'
const { isWindows } = require('which-runtime')
const test = require('brittle')
const b4a = require('b4a')
const streamx = require('streamx')
const { Server, Client } = require('.')

const socketPath = isWindows ? '\\\\.\\pipe\\pear-ipc-test-pipe' : 'test.sock'

test('ipc request', async (t) => {
  t.plan(1)
  const server = new Server({
    socketPath,
    handlers: { get: (params) => params.result }
  })
  t.teardown(() => server.close())
  const client = new Client({
    socketPath,
    connect: true
  })

  await server.ready()
  await client.ready()
  t.is(await client.get({ result: 'good' }), 'good')
})

test('ipc request api wrapped', async (t) => {
  t.plan(1)

  const api = {
    get(method) {
      return async (params) => {
        const result = await method.request(params)
        return 'very ' + result
      }
    }
  }

  const server = new Server({
    socketPath,
    handlers: { get: (params) => params.result }
  })
  t.teardown(() => server.close())
  const client = new Client({
    socketPath,
    api,
    connect: true
  })
  t.teardown(() => server.close())
  await server.ready()
  await client.ready()
  t.is(await client.get({ result: 'good' }), 'very good')
})

test('ipc stream', async (t) => {
  t.plan(4)

  const server = new Server({
    socketPath,
    handlers: {
      messages: (params) => {
        t.is(params.result, 'good')
        const stream = new streamx.PassThrough()
        stream.push('ex')
        setImmediate(() => {
          stream.push('streamly')
          setImmediate(() => {
            stream.push(params.result)
            stream.end()
          })
        })
        return stream
      }
    }
  })
  t.teardown(() => server.close())
  const client = new Client({
    socketPath,
    connect: true
  })
  await server.ready()
  await client.ready()
  const stream = client.messages({ result: 'good' })
  let count = 0
  for await (const data of stream) {
    count += 1
    if (count === 1) t.is(data, 'ex')
    if (count === 2) t.is(data, 'streamly')
    if (count === 3) {
      t.is(data, 'good')
      break
    }
  }
})

test('ipc stream api wrapped', async (t) => {
  t.plan(4)

  const server = new Server({
    socketPath,
    handlers: {
      messages: (params) => {
        t.is(params.result, 'very good')
        const stream = new streamx.PassThrough()
        stream.push('ex')
        setImmediate(() => {
          stream.push('streamly')
          setImmediate(() => {
            stream.push(params.result)
          })
        })
        return stream
      }
    }
  })
  t.teardown(() => server.close())
  const client = new Client({
    socketPath,
    connect: true,
    api: {
      messages(method) {
        return (params) => {
          const stream = method.createRequestStream()
          stream.write({ result: 'very ' + params.result })
          return stream
        }
      }
    }
  })
  await server.ready()
  await client.ready()
  const stream = client.messages({ result: 'good' })
  let count = 0
  for await (const data of stream) {
    count += 1
    if (count === 1) t.is(data, 'ex')
    if (count === 2) t.is(data, 'streamly')
    if (count === 3) {
      t.is(data, 'very good')
      break
    }
  }
})

test('ipc stream w/ opts.onpipeline', async (t) => {
  t.plan(6)
  let serverStream = null
  const server = new Server({
    socketPath,
    onpipeline(src, dst) {
      t.is(src, serverStream)
      t.is(src._readableState.pipeTo, dst)
    },
    handlers: {
      messages: (params) => {
        t.is(params.result, 'good')
        const stream = new streamx.PassThrough()
        serverStream = stream
        stream.push('ex')
        setImmediate(() => {
          stream.push('streamly')
          setImmediate(() => {
            stream.push(params.result)
            stream.end()
          })
        })

        return stream
      }
    }
  })
  t.teardown(() => server.close())
  const client = new Client({
    socketPath,
    connect: true
  })
  await server.ready()
  await client.ready()
  const stream = client.messages({ result: 'good' })
  let count = 0
  for await (const data of stream) {
    count += 1
    if (count === 1) t.is(data, 'ex')
    if (count === 2) t.is(data, 'streamly')
    if (count === 3) {
      t.is(data, 'good')
      break
    }
  }
})

test('server client.at timestamp', async (t) => {
  t.plan(3)
  const server = new Server({
    socketPath,
    handlers: { get: (params) => params.result }
  })
  server.on('client', (client) => {
    t.ok(Number.isInteger(client.at))
    t.ok(Date.now() >= client.at)
  })
  t.teardown(() => server.close())
  const client = new Client({
    socketPath,
    connect: true
  })

  await server.ready()
  await client.ready()

  t.is(await client.get({ result: 'good' }), 'good')
})

test('ipc client clock reaches 0 if client does not respond', async (t) => {
  t.plan(2)
  const server = new Server({
    socketPath
  })
  t.teardown(() => server.close())
  const client = new Client({
    socketPath,
    connect: true
  })
  let pinged = false

  const serverRegister = Server.prototype._register
  const clientRegister = Client.prototype._register

  Server.prototype._register = function (...args) {
    if (this._server === null && this.id > -1) {
      const { _ping } = this._internalHandlers
      this._internalHandlers._ping = (params, client) => {
        pinged = true
        Server.prototype._register = serverRegister
        return _ping(params, client)
      }
      return serverRegister.apply(this, args)
    }
  }
  Client.prototype._register = function (...args) {
    return clientRegister.apply(this, args)
  }

  await server.ready()
  await client.ready()

  client._beat = () => {
    if (server.clients[0].clock === 0) {
      t.is(pinged, true)
      t.pass()
    }
  } // simulate heartbeat failure
})

test('ipc send and shutdown', async (t) => {
  t.plan(5)
  let handledStreamEvent = false
  let resolveNotify
  const notified = new Promise((resolve) => {
    resolveNotify = resolve
  })
  let resolveShutdown
  const shutDown = new Promise((resolve) => {
    resolveShutdown = resolve
  })

  const customMethods = [{ id: 100, name: 'notify', send: true }]
  const server = new Server({
    socketPath,
    methods: customMethods,
    handlers: {
      notify: (params) => {
        resolveNotify(params)
      },
      messages: () => {
        handledStreamEvent = true
        return []
      },
      get: (params) => params.result,
      shutdown: (params) => {
        resolveShutdown(params)
      }
    }
  })
  t.teardown(() => server.close())

  const client = new Client({
    socketPath,
    methods: customMethods,
    connect: true,
    api: {
      messages: (method) => (params) => method.send(params)
    }
  })
  t.teardown(() => client.close())

  await server.ready()
  await client.ready()

  client.notify({ ok: true })
  t.alike(await notified, { ok: true })
  client.messages({})
  t.is(await client.get({ result: 'after-send' }), 'after-send')
  t.is(handledStreamEvent, false, 'events do not invoke stream-only handlers')

  await client.shutdown()
  t.is(await shutDown, null, 'no-arg shutdown reaches the handler as null')
  t.is(client.closed, true)
})

test('ipc request error preserves connection', async (t) => {
  t.plan(3)
  const server = new Server({
    socketPath,
    handlers: {
      get: (params) => {
        if (params.fail) {
          const err = new Error('boom')
          err.code = 'ERR_BOOM'
          throw err
        }
        return params.result
      }
    }
  })
  t.teardown(() => server.close())

  const client = new Client({
    socketPath,
    connect: true
  })
  t.teardown(() => client.close())

  await server.ready()
  await client.ready()

  try {
    await client.get({ fail: true })
    t.fail('expected rejection')
  } catch (err) {
    t.is(err.message, 'boom')
    t.is(err.code, 'ERR_BOOM')
  }

  t.is(await client.get({ result: 'recovered' }), 'recovered')
})

test('ipc stream async iterable', async (t) => {
  t.plan(1)
  const server = new Server({
    socketPath,
    handlers: {
      messages: async function* (params) {
        yield params.prefix + '-1'
        yield params.prefix + '-2'
        yield params.prefix + '-3'
      }
    }
  })
  t.teardown(() => server.close())

  const client = new Client({
    socketPath,
    connect: true
  })
  t.teardown(() => client.close())

  await server.ready()
  await client.ready()

  const received = []
  for await (const chunk of client.messages({ prefix: 'msg' })) {
    received.push(chunk)
  }
  t.alike(received, ['msg-1', 'msg-2', 'msg-3'])
})

test('ipc stream error preserves connection', async (t) => {
  t.plan(4)
  const server = new Server({
    socketPath,
    handlers: {
      messages: (params) => {
        if (params.throwSync) throw new Error('stream-sync-fail')
        const src = new streamx.PassThrough()
        setImmediate(() => {
          const err = new Error('stream-fail')
          err.code = 'ERR_STREAM_FAIL'
          src.destroy(err)
        })
        return src
      },
      get: (params) => params.result
    }
  })
  t.teardown(() => server.close())

  const client = new Client({
    socketPath,
    connect: true
  })
  t.teardown(() => client.close())

  await server.ready()
  await client.ready()

  try {
    for await (const data of client.messages({ throwSync: true })) {
      t.fail('unexpected data: ' + data)
    }
    t.fail('expected stream error')
  } catch (err) {
    t.is(err.code, 'STREAM_DESTROYED')
  }

  try {
    for await (const data of client.messages({ throwSync: false })) {
      t.fail('unexpected data: ' + data)
    }
    t.fail('expected stream error')
  } catch (err) {
    t.is(err.message, 'stream-fail')
    t.is(err.code, 'ERR_STREAM_FAIL')
  }

  t.is(await client.get({ result: 'still-up' }), 'still-up')
})

test('ipc unknown methods (request, send, stream) keep connection alive', async (t) => {
  t.plan(3)
  const server = new Server({
    socketPath,
    handlers: {
      get: (params) => params.result
    }
  })
  t.teardown(() => server.close())

  const client = new Client({
    socketPath,
    connect: true,
    methods: [
      { id: 200, name: 'unknownReq' },
      { id: 201, name: 'unknownSend', send: true },
      { id: 202, name: 'unknownStream', stream: true }
    ]
  })
  t.teardown(() => client.close())

  await server.ready()
  await client.ready()

  await t.exception(() => client.unknownReq({ a: 1 }), /Method not found: 200/)

  client.unknownSend({ a: 1 })

  try {
    for await (const data of client.unknownStream({ a: 1 })) {
      t.fail('unexpected data: ' + data)
    }
    t.fail('expected unknown stream error')
  } catch (err) {
    t.ok(/Method not found: 202/.test(err.message))
  }

  t.is(await client.get({ result: 'alive' }), 'alive')
})

test('ipc request/reply with compact-encoding any values', async (t) => {
  const server = new Server({
    socketPath,
    handlers: { get: (params) => (params === 'no result' ? undefined : params) }
  })
  t.teardown(() => server.close())

  const client = new Client({
    socketPath,
    connect: true,
    api: { get: (method) => (params) => method.request(params) }
  })
  t.teardown(() => client.close())

  await server.ready()
  await client.ready()

  const values = [
    true,
    false,
    0,
    42,
    -42,
    Number.MAX_SAFE_INTEGER,
    -(2 ** 52),
    3.14159,
    '',
    'hello',
    b4a.from([1, 2, 3, 4])
  ]
  for (const value of values) t.alike(await client.get(value), value)

  t.is(await client.get(null), null)
  t.is(await client.get(undefined), null, 'undefined request decodes as null')
  t.is(await client.get('no result'), null, 'undefined reply decodes as null')

  const nested = { values: [true, -99, b4a.from('buf')] }
  t.alike(await client.get([1, 'two', null, undefined, nested]), [
    1,
    'two',
    null,
    null,
    nested
  ])
  t.alike(
    await client.get({
      a: 1,
      b: 'two',
      c: undefined,
      d: null,
      e: { f: [0.5, false] }
    }),
    { a: 1, b: 'two', c: null, d: null, e: { f: [0.5, false] } }
  )

  await t.exception(() => client.get(() => {}), /Unsupported type/)
})
