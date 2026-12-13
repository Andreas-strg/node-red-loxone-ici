"use strict"

const udp = require("../lib/udp-manager")
const codec = require("../lib/codec")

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

    const showListening = () => {
      node.status({
        fill: "green",
        shape: "ring",
        text: RED._("loxone-ici-in.status.listening", { port: node.port })
      })
    }

    const onPacket = (packet, rinfo) => {
      if (node.ownId && packet.targetId !== node.ownId) return
      if (node.miniserverId && packet.sourceId !== node.miniserverId) return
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
      node.status({ fill: "green", shape: "dot", text })
    }

    const onEncrypted = (rinfo) => {
      if (warnedEncrypted) return
      warnedEncrypted = true
      node.warn(RED._("loxone-ici-in.errors.encrypted", { address: rinfo.address }))
      node.status({ fill: "yellow", shape: "ring", text: RED._("loxone-ici-in.status.encrypted") })
    }

    const onSocketError = (err) => {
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
    else receiver.once("listening", showListening)

    node.on("close", function (removed, done) {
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
