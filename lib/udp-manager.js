"use strict"

/**
 * Verwaltet die UDP-Sockets für alle Loxone-ICI-Nodes.
 *
 * - Empfang: pro Bind-Adresse+Port genau ein Socket. Mehrere in-Nodes mit
 *   demselben Port teilen ihn sich (Referenzzählung).
 * - Senden: ein gemeinsamer, nicht gebundener Socket für alle out-Nodes.
 * - Merkt sich pro Port, welche Pakete (Eingänge) schon empfangen wurden,
 *   damit man sie im Editor auswählen kann.
 */
const dgram = require("dgram")
const { EventEmitter } = require("events")
const codec = require("./codec")

const DEFAULT_PORT = 61263
const MAX_SEEN_PER_PORT = 500
/** Abstand zwischen zwei Versuchen, einen belegten oder fehlenden Port erneut zu öffnen */
let RETRY_MS = 10 * 1000

/** @type {Map<string, Receiver>} */
const receivers = new Map()
/** port -> Map(key -> Eintrag) ; bleibt auch nach Schließen des Sockets erhalten */
const seen = new Map()
let sendSocket = null

function receiverKey(port, address) {
  return `${address || "0.0.0.0"}:${port}`
}

function remember(port, packet, rinfo) {
  let map = seen.get(port)
  if (!map) {
    map = new Map()
    seen.set(port, map)
  }
  const key = `${packet.sourceId}\u0000${packet.packetId}`
  map.delete(key) // neu einsortieren -> zuletzt empfangene am Ende
  map.set(key, {
    packetId: packet.packetId,
    sourceId: packet.sourceId,
    targetId: packet.targetId,
    dataType: packet.dataType,
    value: packet.value,
    address: rinfo.address,
    lastSeen: Date.now()
  })
  while (map.size > MAX_SEEN_PER_PORT) map.delete(map.keys().next().value)
}

class Receiver extends EventEmitter {
  constructor(port, address) {
    super()
    this.setMaxListeners(0)
    this.port = port
    this.address = address || undefined
    this.key = receiverKey(port, address)
    this.refs = 0
    this.ready = false
    this.error = null
    this.closed = false
    this.retryTimer = null
    this._open()
  }

  /** Socket anlegen und binden. Klappt das nicht (Port belegt, Adresse fehlt), wird es alle RETRY_MS erneut versucht. */
  _open() {
    const socket = dgram.createSocket({ type: "udp4", reuseAddr: false })
    this.socket = socket
    socket.on("message", (buffer, rinfo) => this._onMessage(buffer, rinfo))
    socket.on("error", (err) => {
      if (socket !== this.socket) return
      this.error = err
      this.ready = false
      this.emit("socket-error", err)
      this._scheduleRetry()
    })
    socket.on("listening", () => {
      if (socket !== this.socket) return
      this.ready = true
      this.error = null
      this.emit("listening")
    })
    try {
      socket.bind(this.port, this.address)
    } catch (err) {
      socket.emit("error", err)
    }
  }

  _scheduleRetry() {
    if (this.closed || this.retryTimer) return
    try { this.socket.close() } catch (e) { /* war nicht offen */ }
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      if (!this.closed) this._open()
    }, RETRY_MS)
    if (this.retryTimer.unref) this.retryTimer.unref()
  }

  _onMessage(buffer, rinfo) {
    let packet
    try {
      packet = codec.decode(buffer)
    } catch (e) {
      this.emit("decode-error", e, rinfo)
      return
    }
    if (packet.kind === "io") {
      remember(this.port, packet, rinfo)
      this.emit("packet", packet, rinfo)
    } else if (packet.kind === "encrypted") {
      this.emit("encrypted", rinfo)
    }
  }

  close() {
    this.closed = true
    clearTimeout(this.retryTimer)
    this.retryTimer = null
    this.removeAllListeners("packet")
    return new Promise((resolve) => {
      try {
        this.socket.close(() => resolve())
      } catch (e) {
        resolve() // war schon geschlossen
      }
    })
  }
}

/**
 * Holt (oder erzeugt) den Empfangs-Socket für Port/Adresse.
 * Jeder Aufruf muss später mit release() freigegeben werden.
 */
function acquire(port, address) {
  port = Number(port) || DEFAULT_PORT
  const key = receiverKey(port, address)
  let r = receivers.get(key)
  if (!r) {
    r = new Receiver(port, address)
    receivers.set(key, r)
  }
  r.refs++
  return r
}

async function release(receiver) {
  if (!receiver) return
  receiver.refs--
  if (receiver.refs > 0) return
  if (receivers.get(receiver.key) === receiver) receivers.delete(receiver.key)
  await receiver.close()
}

function getSendSocket() {
  if (!sendSocket) {
    sendSocket = dgram.createSocket("udp4")
    sendSocket.on("error", () => { /* Fehler werden pro send() gemeldet */ })
    sendSocket.unref()
  }
  return sendSocket
}

/**
 * Sendet ein Paket. Ist ein Empfänger (gebundener Socket) angegeben und
 * betriebsbereit, wird von dessen Port gesendet. Loxone ordnet Pakete
 * dem Remote-System über IP und Port zu, daher ist der feste Absenderport wichtig.
 */
function send(buffer, port, host, receiver) {
  const socket = receiver && receiver.ready && !receiver.error ? receiver.socket : getSendSocket()
  return new Promise((resolve, reject) => {
    socket.send(buffer, Number(port) || DEFAULT_PORT, host, (err) => (err ? reject(err) : resolve()))
  })
}

/** Einträge, die länger nicht empfangen wurden, gelten als veraltet (Loxone wiederholt alle 10 s) */
const STALE_MS = 60 * 1000

/**
 * liefert die bisher empfangenen Eingänge für einen Port (neueste zuerst)
 * @param {{sourceId?: string, targetId?: string, maxAgeMs?: number}} [filter]
 *   sourceId/targetId: nur Pakete dieses Miniservers bzw. an diese ID (leer = alle)
 */
function listSeen(port, filter = {}) {
  const map = seen.get(Number(port) || DEFAULT_PORT)
  if (!map) return []
  const maxAge = filter.maxAgeMs === undefined ? STALE_MS : filter.maxAgeMs
  const now = Date.now()
  return Array.from(map.values())
    .reverse()
    .filter((e) => !filter.sourceId || e.sourceId === filter.sourceId)
    .filter((e) => !filter.targetId || e.targetId === filter.targetId)
    .filter((e) => !maxAge || now - e.lastSeen <= maxAge)
}

/**
 * Lauscht für die angegebene Dauer auf dem Port und liefert danach alle
 * bekannten Eingänge. Ist der Port schon durch einen in-Node geöffnet,
 * wird dieser Socket mitbenutzt.
 */
async function scan(port, address, durationMs, filter = {}, options = {}) {
  const r = acquire(port, address)
  try {
    await new Promise((resolve, reject) => {
      if (r.error) return reject(r.error)
      const cleanup = () => {
        clearTimeout(timer)
        r.removeListener("socket-error", onError)
        r.removeListener("packet", onPacket)
      }
      const onError = (err) => {
        cleanup()
        reject(err)
      }
      // Long-Polling: sobald ein passendes Paket ankommt, sofort antworten
      const onPacket = (packet) => {
        if (!options.untilPacket) return
        if (filter.sourceId && packet.sourceId !== filter.sourceId) return
        if (filter.targetId && packet.targetId !== filter.targetId) return
        cleanup()
        resolve()
      }
      const timer = setTimeout(() => {
        cleanup()
        resolve()
      }, Math.max(0, Math.min(Number(durationMs) || 0, 60000)))
      r.on("socket-error", onError)
      r.on("packet", onPacket)
    })
  } finally {
    await release(r)
  }
  return listSeen(port, filter)
}

/** nur für Tests */
async function _reset() {
  for (const r of receivers.values()) await r.close()
  receivers.clear()
  seen.clear()
  if (sendSocket) {
    sendSocket.close()
    sendSocket = null
  }
}

/** nur für Tests */
function _setRetryMs(ms) {
  RETRY_MS = ms
}

module.exports = { acquire, release, send, listSeen, scan, DEFAULT_PORT, _reset, _setRetryMs }
