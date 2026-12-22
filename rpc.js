'use strict'
const c = require('compact-encoding')
const streamx = require('streamx')
const RPC = require('bare-rpc')
const any = require('./any')

function createRPC(stream, onrequest) {
  const transportStream = {
    get destroying() {
      return Boolean(stream.destroying || stream.destroyed)
    },
    on(event, fn) {
      stream.on(event, fn)
      return this
    },
    write(chunk) {
      if (stream.writableEnded || streamx.isFinishing(stream)) {
        return true
      }
      return stream.write(chunk)
    },
    destroy(err) {
      return stream.destroy(err)
    }
  }

  return new RPC(transportStream, onrequest)
}

function createDuplex(rx, tx) {
  let txFinished = false
  let rxEnded = false

  const duplex = new streamx.Duplex({
    read(cb) {
      rx.resume()
      cb(null)
    },
    write(data, cb) {
      if (tx.destroying) {
        cb(streamx.getStreamError(tx))
        return
      }
      let encoded
      try {
        encoded = c.encode(any, data)
      } catch (err) {
        cb(err)
        return
      }
      tx.write(encoded, cb)
    },
    final(cb) {
      if (tx.destroying || txFinished) {
        cb(null)
        return
      }
      let done = false
      const finish = () => {
        if (done) return
        done = true
        tx.removeListener('finish', finish)
        tx.removeListener('close', finish)
        cb(null)
      }
      tx.once('finish', finish)
      tx.once('close', finish)
      tx.end()
    },
    destroy(cb) {
      const err = streamx.getStreamError(duplex)
      if (!rx.destroying) rx.destroy(err)
      if (!tx.destroying) tx.destroy(err)
      cb(null)
    }
  })

  rx.on('data', (buf) => {
    let value
    try {
      value = c.decode(any, buf)
    } catch (err) {
      duplex.destroy(err)
      return
    }
    if (duplex.push(value) === false) rx.pause()
  })

  rx.on('end', () => {
    rxEnded = true
    duplex.push(null)
  })

  rx.on('error', (err) => {
    duplex.destroy(err)
  })

  rx.on('close', () => {
    if (!rxEnded && !duplex.destroying) duplex.destroy()
  })

  tx.on('finish', () => {
    txFinished = true
  })

  tx.on('error', (err) => {
    duplex.destroy(err)
  })

  tx.on('close', () => {
    if (!txFinished && !duplex.destroying) duplex.destroy()
  })

  return duplex
}

function createMethod(rpc, id) {
  return {
    async request(params) {
      if (!rpc) throw new Error('RPC not ready')
      const req = rpc.request(id)
      req.send(c.encode(any, params))
      const data = await req.reply()
      return c.decode(any, data)
    },
    send(params) {
      if (!rpc) return
      const ev = rpc.event(id)
      ev.send(c.encode(any, params))
    },
    createRequestStream() {
      if (!rpc) throw new Error('RPC not ready')
      const req = rpc.request(id)
      const tx = req.createRequestStream()
      const rx = req.createResponseStream()
      return createDuplex(rx, tx)
    }
  }
}

module.exports = {
  createRPC,
  createDuplex,
  createMethod
}
