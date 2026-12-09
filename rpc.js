'use strict'
const c = require('compact-encoding')
const streamx = require('streamx')
const RPC = require('bare-rpc')
const any = require('./any')

function createTransport(stream) {
  return {
    get destroying() {
      return Boolean(stream.destroying || stream.destroyed)
    },
    on(event, fn) {
      stream.on(event, fn)
      return this
    },
    write(chunk) {
      if (
        stream.destroying ||
        stream.destroyed ||
        stream.writableEnded ||
        streamx.isFinishing(stream) ||
        streamx.isFinished(stream)
      ) {
        return true
      }
      return stream.write(chunk)
    },
    destroy(err) {
      return stream.destroy(err)
    }
  }
}

function createRPC(stream, onrequest) {
  return new RPC(createTransport(stream), onrequest)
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
      if (tx.destroying || tx.destroyed) {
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
      if (tx.destroyed || txFinished) {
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
      if (!rx.destroyed) rx.destroy(err)
      if (!tx.destroyed) tx.destroy(err)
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
    if (!rxEnded && !duplex.destroyed) duplex.destroy()
  })

  tx.on('finish', () => {
    txFinished = true
  })

  tx.on('error', (err) => {
    duplex.destroy(err)
  })

  tx.on('close', () => {
    if (!txFinished && !duplex.destroyed) duplex.destroy()
  })

  return duplex
}

function createMethod(getRpc, id) {
  return {
    async request(params) {
      const rpc = getRpc()
      if (!rpc) throw new Error('RPC not ready')
      const req = rpc.request(id)
      req.send(c.encode(any, params))
      const data = await req.reply()
      return c.decode(any, data)
    },
    send(params) {
      const rpc = getRpc()
      if (!rpc) return
      const ev = rpc.event(id)
      ev.send(c.encode(any, params))
    },
    createRequestStream() {
      const rpc = getRpc()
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
