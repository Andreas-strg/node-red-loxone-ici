"use strict"

const udp = require("../lib/udp-manager")

module.exports = function (RED) {
  /**
   * Konfigurations-Node: eine Verbindung zu einem Loxone Miniserver.
   * Wird von loxone-ici-in und loxone-ici-out gemeinsam genutzt.
   */
  function LoxoneIciConfigNode(config) {
    RED.nodes.createNode(this, config)
    this.name = config.name
    this.host = (config.host || "").trim()
    this.port = Number(config.port) || udp.DEFAULT_PORT
    this.miniserverId = (config.miniserverId || "").trim()
    this.ownId = (config.ownId || "").trim()
    this.listenPort = Number(config.listenPort) || udp.DEFAULT_PORT
    this.bindAddress = (config.bindAddress || "").trim() || undefined
  }

  RED.nodes.registerType("loxone-ici-config", LoxoneIciConfigNode)
}
