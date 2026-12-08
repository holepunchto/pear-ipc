'use strict'
const { isWindows } = require('which-runtime')
const test = require('brittle')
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

test('capabilities reports only implemented handlers', async (t) => {
  class Handlers {
    get(params) {
      return params.result
    }
    info() {
      return new streamx.PassThrough()
    }
    shutdown() {}
  }

  const server = new Server({
    socketPath,
    handlers: new Handlers()
  })
  t.teardown(() => server.close())
  const client = new Client({ socketPath, connect: true })
  await server.ready()
  await client.ready()
  t.teardown(() => client.close())

  const caps = await client.capabilities()
  t.is(caps.ipcVersion, require('./package.json').version)
  t.alike(
    caps.methods.find((m) => m.name === 'get'),
    { id: 37, name: 'get', stream: false, send: false }
  )
  t.alike(
    caps.methods.find((m) => m.name === 'info'),
    { id: 0, name: 'info', stream: true, send: false }
  )
  t.alike(
    caps.methods.find((m) => m.name === 'shutdown'),
    { id: 23, name: 'shutdown', stream: false, send: true }
  )
  t.alike(
    caps.methods.find((m) => m.name === 'capabilities'),
    { id: 62, name: 'capabilities', stream: false, send: false }
  )
  t.is(
    caps.methods.find((m) => m.name === 'presets'),
    undefined
  )
  t.is(
    caps.methods.find((m) => m.name === 'wakeup'),
    undefined
  )
})

test('capabilities client.supports and deduplicated caching', async (t) => {
  let calls = 0
  const server = new Server({
    socketPath,
    methods: [
      { id: 100, name: 'custom' },
      { id: 101, name: 'declaredOnly' }
    ],
    handlers: {
      custom: () => 'ok',
      capabilities: (_, srv) => {
        calls++
        return srv._capabilities()
      }
    }
  })
  t.teardown(() => server.close())
  const client = new Client({
    socketPath,
    methods: [
      { id: 100, name: 'custom' },
      { id: 101, name: 'declaredOnly' }
    ],
    connect: true
  })
  await server.ready()
  await client.ready()
  t.teardown(() => client.close())

  const results = await Promise.all([
    client.supports('custom'),
    client.supports('capabilities'),
    client.supports('declaredOnly'),
    client.supports('info'),
    client.supports('nope')
  ])
  t.alike(results, [true, true, false, false, false])
  t.is(calls, 1)
})

test('capabilities caches null fallback when server rejects', async (t) => {
  let calls = 0
  const server = new Server({
    socketPath,
    handlers: {
      capabilities: () => {
        calls++
        throw new Error('Method not found')
      },
      get: (params) => params.result
    }
  })
  t.teardown(() => server.close())
  const client = new Client({ socketPath, connect: true })
  await server.ready()
  await client.ready()
  t.teardown(() => client.close())

  t.is(await client.capabilities(), null)
  t.is(await client.supports('get'), false)
  t.is(calls, 1)
  t.is(await client.get({ result: 'still works' }), 'still works')
})

test('unknown method id closes client without crashing server', async (t) => {
  const server = new Server({
    socketPath,
    handlers: { get: (params) => params.result }
  })
  t.teardown(() => server.close())
  const badClient = new Client({
    socketPath,
    methods: [{ id: 999, name: 'futureMethod' }],
    connect: true
  })
  const goodClient = new Client({ socketPath, connect: true })
  await server.ready()
  await badClient.ready()
  await goodClient.ready()
  t.teardown(() => badClient.close())
  t.teardown(() => goodClient.close())

  await t.exception(() => badClient.futureMethod())
  t.is(await goodClient.get({ result: 'alive' }), 'alive')
})
