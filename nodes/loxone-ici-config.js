"use strict"

const udp = require("../lib/udp-manager")

/** "http://192.168.1.10/" oder "192.168.1.10:80" -> "192.168.1.10" */
function normalizeHost(host) {
  let h = String(host || "").trim()
  h = h.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "") // http:// usw.
  h = h.split(/[/?#]/)[0] // Pfad
  if (/^[^:]+:\d+$/.test(h)) h = h.split(":")[0] // Port (nicht bei IPv6)
  return h
}

module.exports = function (RED) {
  /**
   * Konfigurations-Node: eine Verbindung zu einem Loxone Miniserver.
   * Wird von loxone-ici-in und loxone-ici-out gemeinsam genutzt.
   */
  function LoxoneIciConfigNode(config) {
    RED.nodes.createNode(this, config)
    this.name = config.name
    this.host = normalizeHost(config.host)
    this.port = Number(config.port) || udp.DEFAULT_PORT
    this.miniserverId = (config.miniserverId || "").trim()
    this.ownId = (config.ownId || "").trim()
    this.listenPort = Number(config.listenPort) || udp.DEFAULT_PORT
    this.bindAddress = (config.bindAddress || "").trim() || undefined
  }

  RED.nodes.registerType("loxone-ici-config", LoxoneIciConfigNode)
}

module.exports.normalizeHost = normalizeHost
