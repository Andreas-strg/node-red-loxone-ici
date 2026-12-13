"use strict"

const udp = require("../lib/udp-manager")
const codec = require("../lib/codec")

module.exports = function (RED) {
  function LoxoneIciOutNode(config) {
    RED.nodes.createNode(this, config)
    const node = this

    node.server = RED.nodes.getNode(config.server)
    node.host = node.server ? node.server.host : ""
    node.port = node.server ? node.server.port : udp.DEFAULT_PORT
    node.ownId = node.server ? node.server.ownId : ""
    node.miniserverId = node.server ? node.server.miniserverId : ""
    node.packetId = (config.packetId || "").trim()
    node.dataType = config.dataType || "auto"
    const repeatSec = config.repeat === "" || config.repeat === undefined ? 10 : Number(config.repeat)
    node.repeatMs = Number.isFinite(repeatSec) && repeatSec > 0 ? repeatSec * 1000 : 0

    /** packetId -> { buffer, timer } : letzter Wert je Ausgang, für zyklisches Senden */
    const outputs = new Map()

    const configError = (() => {
      if (!node.server) return RED._("loxone-ici-out.errors.noServer")
      if (!node.host) return RED._("loxone-ici-out.errors.noHost")
      if (!codec.isValidId(node.ownId) || !codec.isValidId(node.miniserverId)) {
        return RED._("loxone-ici-out.errors.idTooLong")
      }
      if (node.packetId && !codec.isValidId(node.packetId)) return RED._("loxone-ici-out.errors.idTooLong")
      return null
    })()
    if (configError) {
      node.status({ fill: "red", shape: "ring", text: configError })
    }

    // Vom Empfangsport des Konfigurations-Nodes senden (Loxone erwartet IP + Port
    // des Remote-Systems). Klappt das Binden nicht, wird von einem freien Port gesendet.
    let receiver = null
    const onSourceError = (err) => {
      node.warn(RED._("loxone-ici-out.errors.sourcePort", { port: node.server.listenPort, error: err.code || err.message }))
    }
    if (!configError) {
      try {
        receiver = udp.acquire(node.server.listenPort, node.server.bindAddress)
        receiver.on("socket-error", onSourceError)
      } catch (err) {
        receiver = null
      }
    }

    const transmit = (packetId) => {
      const entry = outputs.get(packetId)
      if (!entry) return Promise.resolve()
      return udp.send(entry.buffer, node.port, node.host, receiver)
    }

    const schedule = (packetId) => {
      const entry = outputs.get(packetId)
      if (!entry) return
      clearInterval(entry.timer)
      if (!node.repeatMs) return
      entry.timer = setInterval(() => {
        transmit(packetId).catch((err) => node.status({ fill: "red", shape: "ring", text: err.code || err.message }))
      }, node.repeatMs)
    }

    node.on("input", function (msg, send, done) {
      if (configError) {
        done(configError)
        return
      }
      const packetId = node.packetId || (typeof msg.topic === "string" ? msg.topic.trim() : "")
      if (!packetId) {
        done(RED._("loxone-ici-out.errors.noPacketId"))
        return
      }
      const dataType = node.dataType === "msg" ? msg.dataType || "auto" : node.dataType

      let encoded
      try {
        encoded = codec.encode({
          ownId: node.ownId,
          remoteId: node.miniserverId,
          packetId,
          dataType,
          value: msg.payload
        })
      } catch (err) {
        node.status({ fill: "red", shape: "ring", text: err.message.slice(0, 40) })
        done(err)
        return
      }

      const previous = outputs.get(packetId)
      outputs.set(packetId, { buffer: encoded.buffer, timer: previous && previous.timer })
      schedule(packetId)

      transmit(packetId).then(
        () => {
          let text = typeof encoded.value === "object" ? JSON.stringify(encoded.value) : String(encoded.value)
          if (text.length > 30) text = text.slice(0, 29) + "…"
          node.status({ fill: "green", shape: "dot", text: `${packetId}: ${text}` })
          done()
        },
        (err) => {
          node.status({ fill: "red", shape: "ring", text: err.code || err.message })
          done(err)
        }
      )
    })

    node.on("close", function (done) {
      for (const entry of outputs.values()) clearInterval(entry.timer)
      outputs.clear()
      node.status({})
      const r = receiver
      receiver = null
      if (r) r.removeListener("socket-error", onSourceError)
      udp.release(r).then(() => done(), () => done())
    })
  }

  RED.nodes.registerType("loxone-ici-out", LoxoneIciOutNode)
}
