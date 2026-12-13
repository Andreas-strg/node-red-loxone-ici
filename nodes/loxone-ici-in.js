"use strict"

const udp = require("../lib/udp-manager")
const codec = require("../lib/codec")

/** ohne passendes Paket so lange gilt der Miniserver als offline (Loxone wiederholt alle 10 s) */
let OFFLINE_MS = 30 * 1000
let WATCHDOG_MS = 5 * 1000

module.exports = function (RED) {
  function LoxoneIciInNode(config) {
    RED.nodes.createNode(this, config)
    const node = this

    node.server = RED.nodes.getNode(config.server)
    node.packetId = (config.packetId || "").trim()
    node.onlyChange = config.onlyChange === true || config.onlyChange === "true"

    if (!node.server) {
      node.status({ fill: "red", shape: "ring", text: RED._("loxone-ici-in.errors.noServer") })
      node.error(RED._("loxone-ici-in.errors.noServer"))
      return
    }
    node.port = node.server.listenPort
    node.bindAddress = node.server.bindAddress
    node.ownId = node.server.ownId
    node.miniserverId = node.server.miniserverId

    const lastValues = new Map()
    /** packetId -> { value, dataType } : alle Eingänge (Modus ohne Paket-ID) */
    const allValues = new Map()
    let warnedEncrypted = false
    let warnedWrongId = false
    let lastErrorCode = null
    /** Zeitpunkt des letzten passenden Pakets vom Miniserver (0 = noch keins) */
    let lastFromMiniserver = 0
    /** letztes Paket, das an eine andere ID ging oder von einem anderen Miniserver kam */
    let lastMismatch = null
    /** "listening" | "data" | "offline" | "wrongId" | "error" */
    let state = "listening"
    const startedAt = Date.now()

    // Schlüssel ohne Parameter übersetzt der Editor in seiner eigenen Sprache
    const setState = (next, status) => {
      state = next
      node.status(status)
    }

    const showListening = () => {
      lastErrorCode = null
      setState("listening", {
        fill: "green",
        shape: "ring",
        text: "loxone-ici-in.status.waiting"
      })
    }

    // Loxone wiederholt jeden Ausgang alle 10 s. Kommt länger nichts, ist der Miniserver offline
    // oder schickt an eine andere Adresse/ID.
    const watchdog = setInterval(() => {
      if (state === "error") return
      const since = lastFromMiniserver || startedAt
      if (Date.now() - since < OFFLINE_MS) return
      if (lastMismatch && Date.now() - lastMismatch.at < OFFLINE_MS) {
        if (state !== "wrongId") {
          setState("wrongId", { fill: "yellow", shape: "ring", text: "loxone-ici-in.status.wrongId" })
        }
        if (!warnedWrongId) {
          warnedWrongId = true
          node.warn(RED._("loxone-ici-in.errors.wrongId", {
            sourceId: lastMismatch.sourceId,
            targetId: lastMismatch.targetId,
            miniserverId: node.miniserverId || "-",
            ownId: node.ownId || "-"
          }))
        }
      } else if (state !== "offline") {
        setState("offline", { fill: "red", shape: "ring", text: "loxone-ici-in.status.offline" })
      }
    }, WATCHDOG_MS)

    const onPacket = (packet, rinfo) => {
      if ((node.ownId && packet.targetId !== node.ownId) || (node.miniserverId && packet.sourceId !== node.miniserverId)) {
        lastMismatch = { sourceId: packet.sourceId, targetId: packet.targetId, at: Date.now() }
        return
      }
      lastFromMiniserver = Date.now()
      if (state === "offline" || state === "wrongId" || state === "listening") {
        warnedWrongId = false
        if (node.packetId) setState("data", { fill: "green", shape: "dot", text: "loxone-ici-in.status.connected" })
      }
      if (node.packetId && packet.packetId !== node.packetId) return

      if (node.onlyChange) {
        const serialized = JSON.stringify(packet.value)
        const key = `${packet.sourceId}\u0000${packet.packetId}`
        if (lastValues.get(key) === serialized) return
        lastValues.set(key, serialized)
      }

      const loxone = {
        sourceId: packet.sourceId,
        targetId: packet.targetId,
        address: rinfo.address,
        port: rinfo.port
      }

      if (node.packetId) {
        node.send({ topic: packet.packetId, payload: packet.value, dataType: packet.dataType, loxone })
      } else {
        // Ohne Paket-ID: alle bisher empfangenen Eingänge als Objekt { Paket-ID: Wert }
        allValues.set(packet.packetId, { value: packet.value, dataType: packet.dataType })
        const payload = {}
        const dataTypes = {}
        const ids = Array.from(allValues.keys()).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
        for (const id of ids) {
          payload[id] = allValues.get(id).value
          dataTypes[id] = allValues.get(id).dataType
        }
        node.send({ payload, dataTypes, changed: packet.packetId, loxone })
      }

      let text
      if (node.packetId) {
        text = typeof packet.value === "object" ? JSON.stringify(packet.value) : String(packet.value)
        if (text.length > 30) text = text.slice(0, 29) + "…"
      } else {
        // Schlüssel statt Text: der Editor übersetzt ihn in seiner eigenen Sprache
        text = "loxone-ici-in.status.connected"
      }
      setState("data", { fill: "green", shape: "dot", text })
    }

    const onEncrypted = (rinfo) => {
      if (warnedEncrypted) return
      warnedEncrypted = true
      node.warn(RED._("loxone-ici-in.errors.encrypted", { address: rinfo.address }))
      node.status({ fill: "yellow", shape: "ring", text: RED._("loxone-ici-in.status.encrypted") })
    }

    const onSocketError = (err) => {
      const repeated = lastErrorCode === (err.code || err.message)
      lastErrorCode = err.code || err.message
      state = "error"
      if (repeated) return // der Port wird alle 10 s erneut versucht, Fehler nur einmal melden
      if (err.code === "EADDRNOTAVAIL") {
        node.error(RED._("loxone-ici-in.errors.addrNotAvail", { address: node.bindAddress }))
        node.status({ fill: "red", shape: "ring", text: RED._("loxone-ici-in.status.addrNotAvail", { address: node.bindAddress }) })
        return
      }
      if (err.code === "EADDRINUSE") {
        node.error(RED._("loxone-ici-in.errors.addrInUse", { port: node.port }))
        node.status({ fill: "red", shape: "ring", text: RED._("loxone-ici-in.status.addrInUse", { port: node.port }) })
        return
      }
      node.error(RED._("loxone-ici-in.errors.socket", { port: node.port, error: err.message }))
      node.status({ fill: "red", shape: "ring", text: err.code || err.message })
    }

    if (node.ownId && !codec.isValidId(node.ownId)) {
      clearInterval(watchdog)
      node.status({ fill: "red", shape: "ring", text: RED._("loxone-ici-in.errors.idTooLong") })
      node.error(RED._("loxone-ici-in.errors.idTooLong"))
      return
    }

    let receiver
    try {
      receiver = udp.acquire(node.port, node.bindAddress)
    } catch (err) {
      onSocketError(err)
      return
    }
    receiver.on("packet", onPacket)
    receiver.on("encrypted", onEncrypted)
    receiver.on("socket-error", onSocketError)
    if (receiver.error) onSocketError(receiver.error)
    else if (receiver.ready) showListening()
    receiver.on("listening", showListening)

    node.on("close", function (removed, done) {
      clearInterval(watchdog)
      receiver.removeListener("packet", onPacket)
      receiver.removeListener("encrypted", onEncrypted)
      receiver.removeListener("socket-error", onSocketError)
      receiver.removeListener("listening", showListening)
      node.status({})
      udp.release(receiver).then(() => done(), () => done())
    })
  }

  RED.nodes.registerType("loxone-ici-in", LoxoneIciInNode)

  // ---- Editor-API: empfangene Eingänge zum Auswählen ----
  const perm = RED.auth.needsPermission("loxone-ici-in.read")

  RED.httpAdmin.get("/loxone-ici/inputs", perm, function (req, res) {
    res.json(udp.listSeen(Number(req.query.port) || udp.DEFAULT_PORT, {
      sourceId: (req.query.miniserverId || "").trim(),
      targetId: (req.query.ownId || "").trim()
    }))
  })

  RED.httpAdmin.post("/loxone-ici/scan", RED.auth.needsPermission("loxone-ici-in.write"), function (req, res) {
    const body = req.body || {}
    const port = Number(body.port) || udp.DEFAULT_PORT
    const address = (body.bindAddress || "").trim() || undefined
    const duration = Math.min(Math.max(Number(body.duration) || 10, 1), 60) * 1000
    const filter = { sourceId: (body.miniserverId || "").trim(), targetId: (body.ownId || "").trim() }
    udp.scan(port, address, duration, filter, { untilPacket: body.untilPacket === true }).then(
      (list) => res.json(list),
      (err) => res.status(500).json({ error: err.code || err.message })
    )
  })
}

/** nur für Tests */
module.exports._setTimings = function (offlineMs, watchdogMs) {
  OFFLINE_MS = offlineMs
  WATCHDOG_MS = watchdogMs
}
