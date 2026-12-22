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

  return new RPC(transportStream, onrequest)
}

function decodeStream(rx) {
  let ended = false

  const stream = new streamx.Readable({
    read(cb) {
      rx.resume()
      cb(null)
    },
    destroy(cb) {
      if (!rx.destroyed) rx.destroy(streamx.getStreamError(stream))
      cb(null)
    }
  })

  rx.on('data', (buf) => {
    let value
    try {
      value = c.decode(any, buf)
    } catch (err) {
      stream.destroy(err)
      return
    }
    if (stream.push(value) === false) rx.pause()
  })

  rx.on('end', () => {
    ended = true
    stream.push(null)
  })

  rx.on('error', (err) => {
    stream.destroy(err)
  })

  rx.on('close', () => {
    if (!ended && !stream.destroyed) stream.destroy()
  })

  return stream
}

function encodeStream(tx) {
  let finished = false

  const stream = new streamx.Writable({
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
      if (tx.destroyed || finished) {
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
      if (!tx.destroyed) tx.destroy(streamx.getStreamError(stream))
      cb(null)
    }
  })

  tx.on('finish', () => {
    finished = true
  })

  tx.on('error', (err) => {
    stream.destroy(err)
  })

  tx.on('close', () => {
    if (!finished && !stream.destroyed) stream.destroy()
  })

  return stream
}

module.exports = {
  createRPC,
  decodeStream,
  encodeStream
}
