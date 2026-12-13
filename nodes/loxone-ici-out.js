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

    /** übersetzt Fehler aus lib/codec in die Sprache des Editors */
    const translate = (err) => {
      if (!(err instanceof codec.CodecError)) return err.message
      const params = Object.assign({}, err.params)
      if (params.label) {
        const key = "loxone-ici-out.fields." + params.label
        const label = RED._(key)
        params.label = label === key ? params.label : label
      }
      const key = "loxone-ici-out.codec." + err.code
      const text = RED._(key, params)
      return text === key ? err.message : text
    }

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
      const typeFor = (entryType, id) => {
        if (entryType) return entryType
        if (node.dataType !== "msg") return node.dataType
        if (msg.dataType && typeof msg.dataType === "object") return msg.dataType[id] || "auto"
        if (msg.dataTypes && typeof msg.dataTypes === "object") return msg.dataTypes[id] || "auto"
        return msg.dataType || "auto"
      }

      // Mehrere Werte: ohne Paket-ID im Node und ohne msg.topic wird
      // { Paket-ID: Wert } oder [ { packetId, value, dataType }, ... ] erwartet.
      const topic = typeof msg.topic === "string" || typeof msg.topic === "number" ? String(msg.topic).trim() : ""
      let entries
      if (!node.packetId && !topic && msg.payload !== null && typeof msg.payload === "object" && !Buffer.isBuffer(msg.payload)) {
        if (Array.isArray(msg.payload)) {
          entries = msg.payload.map((e) => {
            const id = e && (e.packetId !== undefined ? e.packetId : e.id)
            return { packetId: id === undefined || id === null ? "" : String(id).trim(), value: e ? e.value : undefined, dataType: typeFor(e && (e.dataType || e.type), id) }
          })
        } else {
          entries = Object.keys(msg.payload).map((id) => ({ packetId: id.trim(), value: msg.payload[id], dataType: typeFor(null, id) }))
        }
        if (!entries.length || entries.some((e) => !e.packetId)) {
          done(RED._("loxone-ici-out.errors.noPacketId"))
          return
        }
      } else {
        const packetId = node.packetId || topic
        if (!packetId) {
          done(RED._("loxone-ici-out.errors.noPacketId"))
          return
        }
        entries = [{ packetId, value: msg.payload, dataType: typeFor(null, packetId) }]
      }

      const encodedList = []
      try {
        for (const e of entries) {
          const encoded = codec.encode({
            ownId: node.ownId,
            remoteId: node.miniserverId,
            packetId: e.packetId,
            dataType: e.dataType,
            value: e.value
          })
          encodedList.push({ packetId: e.packetId, encoded })
        }
      } catch (err) {
        const failed = entries[encodedList.length]
        const text = (entries.length > 1 ? failed.packetId + ": " : "") + translate(err)
        node.status({ fill: "red", shape: "ring", text: text.slice(0, 40) })
        done(new Error(text))
        return
      }

      for (const { packetId, encoded } of encodedList) {
        const previous = outputs.get(packetId)
        outputs.set(packetId, { buffer: encoded.buffer, timer: previous && previous.timer })
        schedule(packetId)
      }

      Promise.all(encodedList.map(({ packetId }) => transmit(packetId))).then(
        () => {
          let text
          if (encodedList.length === 1) {
            const v = encodedList[0].encoded.value
            text = typeof v === "object" ? JSON.stringify(v) : String(v)
          } else {
            // Schlüssel statt Text: der Editor übersetzt ihn in seiner eigenen Sprache
            text = "loxone-ici-out.status.sent"
          }
          if (text.length > 30) text = text.slice(0, 29) + "…"
          node.status({ fill: "green", shape: "dot", text })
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
