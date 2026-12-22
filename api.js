'use strict'

class Internal {
  _pinging = true
  _ping(request) {
    return () => this._pinging && request({ beat: 'ping' })
  }
}

class API extends Internal {
  #ipc = null

  constructor(ipc) {
    super()
    this.#ipc = ipc
  }

  wakeup(request) {
    return (link, storage, appdev, selfwake, startId) =>
      request({ args: [link, storage, appdev, selfwake, startId] })
  }

  shutdown(send) {
    return async () => {
      if (this.#ipc.closed || this.#ipc.closing) return
      this._pinging = false
      send()
      await this.#ipc.close()
    }
  }
}

module.exports = API
