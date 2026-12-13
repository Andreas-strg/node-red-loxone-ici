"use strict"
const test = require("node:test")
const assert = require("node:assert")
const dgram = require("dgram")
const helper = require("node-red-node-test-helper")
const inNode = require("../nodes/loxone-ici-in.js")
const outNode = require("../nodes/loxone-ici-out.js")
const cfgNode = require("../nodes/loxone-ici-config.js")
const codec = require("../lib/codec")
const udp = require("../lib/udp-manager")

helper.init(require.resolve("node-red"))

function freePort() {
  return new Promise((resolve) => {
    const s = dgram.createSocket("udp4")
    s.bind(0, "127.0.0.1", () => {
      const { port } = s.address()
      s.close(() => resolve(port))
    })
  })
}

function sendUdp(buffer, port) {
  return new Promise((resolve, reject) => {
    const s = dgram.createSocket("udp4")
    s.send(buffer, port, "127.0.0.1", (err) => {
      s.close()
      err ? reject(err) : resolve()
    })
  })
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms))

test.before(() => new Promise((r) => helper.startServer(r)))
test.after(() => new Promise((r) => helper.stopServer(r)))
test.afterEach(async () => {
  await helper.unload()
  await udp._reset()
})

function load(nodes, flow, creds) {
  return new Promise((resolve) => helper.load(nodes, flow, creds || {}, resolve))
}

test("in-Node gibt empfangene Werte aus und filtert nach Eingang", async () => {
  const port = await freePort()
  await load([cfgNode, inNode], [
    { id: "c1", type: "loxone-ici-config", listenPort: port, bindAddress: "127.0.0.1", ownId: "nodered", miniserverId: "ms1" },
    { id: "n1", type: "loxone-ici-in", server: "c1", packetId: "temp", wires: [["h1"]] },
    { id: "h1", type: "helper" }
  ])
  const h1 = helper.getNode("h1")
  const received = new Promise((resolve) => h1.on("input", resolve))
  await wait(50)
  const pkt = (id, value, target = "nodered") =>
    codec.encode({ ownId: "ms1", remoteId: target, packetId: id, dataType: "analog", value }).buffer
  await sendUdp(pkt("other", 1), port) // falscher Eingang
  await sendUdp(pkt("temp", 2, "fremd"), port) // falsche Ziel-ID
  await sendUdp(pkt("temp", 21.5), port)
  const msg = await received
  assert.strictEqual(msg.payload, 21.5)
  assert.strictEqual(msg.topic, "temp")
  assert.strictEqual(msg.dataType, "analog")
  assert.strictEqual(msg.loxone.sourceId, "ms1")
})

test("in-Node 'nur bei Änderung' unterdrückt gleiche Werte", async () => {
  const port = await freePort()
  await load([cfgNode, inNode], [
    { id: "c1", type: "loxone-ici-config", listenPort: port, bindAddress: "127.0.0.1" },
    { id: "n1", type: "loxone-ici-in", server: "c1", packetId: "sw", onlyChange: true, wires: [["h1"]] },
    { id: "h1", type: "helper" }
  ])
  const msgs = []
  helper.getNode("h1").on("input", (m) => msgs.push(m.payload))
  await wait(50)
  const pkt = (v) => codec.encode({ ownId: "ms1", remoteId: "x", packetId: "sw", dataType: "digital", value: v }).buffer
  for (const v of [true, true, false, false, true]) await sendUdp(pkt(v), port)
  await wait(200)
  assert.deepStrictEqual(msgs, [true, false, true])
})

test("zwei in-Nodes teilen sich denselben Port, Liste empfangener Eingänge", async () => {
  const port = await freePort()
  await load([cfgNode, inNode], [
    { id: "c1", type: "loxone-ici-config", listenPort: port, bindAddress: "127.0.0.1" },
    { id: "a", type: "loxone-ici-in", server: "c1", packetId: "txt", wires: [["ha"]] },
    { id: "b", type: "loxone-ici-in", server: "c1", wires: [["hb"]] },
    { id: "ha", type: "helper" },
    { id: "hb", type: "helper" }
  ])
  const both = Promise.all([
    new Promise((r) => helper.getNode("ha").on("input", r)),
    new Promise((r) => helper.getNode("hb").on("input", r))
  ])
  await wait(50)
  await sendUdp(codec.encode({ ownId: "ms1", remoteId: "x", packetId: "txt", dataType: "text", value: "hi" }).buffer, port)
  await both
  const res = await helper.request().get("/loxone-ici/inputs?port=" + port).expect(200)
  assert.strictEqual(res.body.length, 1)
  assert.strictEqual(res.body[0].packetId, "txt")
  assert.strictEqual(res.body[0].dataType, "text")
  assert.strictEqual(res.body[0].value, "hi")
})

test("Suche über die Editor-API findet Eingänge ohne deployten Node", async () => {
  const port = await freePort()
  await load([cfgNode, inNode], [])
  const req = helper.request().post("/loxone-ici/scan").send({ port, bindAddress: "127.0.0.1", duration: 1 })
  const pending = req.then((r) => r)
  await wait(300)
  await sendUdp(codec.encode({ ownId: "ms1", remoteId: "x", packetId: "lux", dataType: "analog", value: 300 }).buffer, port)
  const res = await pending
  assert.strictEqual(res.status, 200)
  assert.deepStrictEqual(res.body.map((i) => i.packetId), ["lux"])
})

test("out-Node sendet korrektes Paket und wiederholt zyklisch", async () => {
  const port = await freePort()
  const sock = dgram.createSocket("udp4")
  const packets = []
  sock.on("message", (b) => packets.push(codec.decode(b)))
  await new Promise((r) => sock.bind(port, "127.0.0.1", r))
  try {
    await load([cfgNode, outNode], [
      { id: "c1", type: "loxone-ici-config", host: "127.0.0.1", port, miniserverId: "ms1", ownId: "nodered" },
      { id: "o1", type: "loxone-ici-out", server: "c1", packetId: "", dataType: "digital", repeat: 0.3 }
    ])
    helper.getNode("o1").receive({ topic: "licht", payload: "on" })
    await wait(800)
    assert.ok(packets.length >= 2, "erwartet Erstsendung plus Wiederholung, bekam " + packets.length)
    const p = packets[0]
    assert.strictEqual(p.sourceId, "nodered")
    assert.strictEqual(p.targetId, "ms1")
    assert.strictEqual(p.packetId, "licht")
    assert.strictEqual(p.dataType, "digital")
    assert.strictEqual(p.value, true)
  } finally {
    sock.close()
  }
})

test("out-Node meldet Fehler bei ungültigem Wert", async () => {
  await load([cfgNode, outNode], [
    { id: "c1", type: "loxone-ici-config", host: "127.0.0.1", port: 9, miniserverId: "ms1", ownId: "nr" },
    { id: "o1", type: "loxone-ici-out", server: "c1", packetId: "temp", dataType: "analog", repeat: 0 }
  ])
  const o1 = helper.getNode("o1")
  const errored = new Promise((r) => o1.on("call:error", r))
  o1.receive({ payload: "keine zahl" })
  await errored
})

test("in-Node meldet verständlich, wenn die Bind-Adresse nicht zum Rechner gehört", async () => {
  const port = await freePort()
  await load([cfgNode, inNode], [{ id: "c1", type: "loxone-ici-config", listenPort: port, bindAddress: "192.0.2.123" }, { id: "n1", type: "loxone-ici-in", server: "c1", wires: [] }])
  const n1 = helper.getNode("n1")
  const err = await new Promise((r) => n1.on("call:error", r))
  // im Test-Helper sind die Sprachdateien nicht geladen, daher kommt der Schlüssel zurück
  assert.match(String(err.args[0]), /addrNotAvail|nicht zu diesem Rechner|does not belong/)
})

test("in- und out-Node melden fehlenden Konfigurations-Node", async () => {
  await load([cfgNode, inNode, outNode], [
    { id: "n1", type: "loxone-ici-in", server: "", wires: [] },
    { id: "o1", type: "loxone-ici-out", server: "", packetId: "x" }
  ])
  const o1 = helper.getNode("o1")
  const errored = new Promise((r) => o1.on("call:error", r))
  o1.receive({ payload: 1 })
  const err = await errored
  assert.match(String(err.args[0]), /noServer/)
})

test("zwei Miniserver-Konfigurationen in einem Flow", async () => {
  const p1 = await freePort()
  const p2 = await freePort()
  await load([cfgNode, inNode], [
    { id: "c1", type: "loxone-ici-config", listenPort: p1, bindAddress: "127.0.0.1", ownId: "5", miniserverId: "1" },
    { id: "c2", type: "loxone-ici-config", listenPort: p2, bindAddress: "127.0.0.1", ownId: "5", miniserverId: "2" },
    { id: "a", type: "loxone-ici-in", server: "c1", wires: [["ha"]] },
    { id: "b", type: "loxone-ici-in", server: "c2", wires: [["hb"]] },
    { id: "ha", type: "helper" },
    { id: "hb", type: "helper" }
  ])
  const got = { a: [], b: [] }
  helper.getNode("ha").on("input", (m) => got.a.push(m.loxone.sourceId))
  helper.getNode("hb").on("input", (m) => got.b.push(m.loxone.sourceId))
  await wait(50)
  const pkt = (src) => codec.encode({ ownId: src, remoteId: "5", packetId: "10", dataType: "digital", value: true }).buffer
  await sendUdp(pkt("1"), p1)
  await sendUdp(pkt("2"), p2)
  await sendUdp(pkt("9"), p1) // fremder Miniserver auf Port 1 -> ignoriert
  await wait(200)
  assert.deepStrictEqual(got, { a: ["1"], b: ["2"] })
})

test("out-Node sendet vom Empfangsport des Konfigurations-Nodes", async () => {
  const target = await freePort()
  const listen = await freePort()
  const sock = dgram.createSocket("udp4")
  const from = []
  sock.on("message", (b, rinfo) => from.push(rinfo.port))
  await new Promise((r) => sock.bind(target, "127.0.0.1", r))
  try {
    await load([cfgNode, outNode], [
      { id: "c1", type: "loxone-ici-config", host: "127.0.0.1", port: target, listenPort: listen, bindAddress: "127.0.0.1", miniserverId: "1", ownId: "5" },
      { id: "o1", type: "loxone-ici-out", server: "c1", packetId: "test", dataType: "digital", repeat: 0 }
    ])
    await wait(50)
    helper.getNode("o1").receive({ payload: true })
    await wait(200)
    assert.deepStrictEqual(from, [listen])
  } finally {
    sock.close()
  }
})

test("Liste zeigt nur Eingänge des eingestellten Miniservers und keine veralteten", async () => {
  const port = await freePort()
  await load([cfgNode, inNode], [
    { id: "c1", type: "loxone-ici-config", listenPort: port, bindAddress: "127.0.0.1", ownId: "5", miniserverId: "ms" },
    { id: "n1", type: "loxone-ici-in", server: "c1", wires: [[]] }
  ])
  await wait(50)
  const pkt = (src, id) => codec.encode({ ownId: src, remoteId: "5", packetId: id, dataType: "digital", value: false }).buffer
  await sendUdp(pkt("1", "10"), port) // alte Miniserver-ID
  await sendUdp(pkt("ms", "10"), port)
  await sendUdp(pkt("ms", "x14"), port)
  await wait(100)
  const res = await helper.request().get(`/loxone-ici/inputs?port=${port}&miniserverId=ms&ownId=5`).expect(200)
  assert.deepStrictEqual(res.body.map((e) => e.sourceId + ":" + e.packetId).sort(), ["ms:10", "ms:x14"])
  const all = udp.listSeen(port, { maxAgeMs: 0 })
  assert.strictEqual(all.length, 3)
  await wait(5)
  assert.strictEqual(udp.listSeen(port, { maxAgeMs: 1 }).length, 0)
})

test("Suche antwortet sofort, wenn ein Paket ankommt (Long-Polling)", async () => {
  const port = await freePort()
  await load([cfgNode, inNode], [])
  const started = Date.now()
  const pending = helper.request().post("/loxone-ici/scan")
    .send({ port, bindAddress: "127.0.0.1", duration: 10, untilPacket: true, miniserverId: "ms", ownId: "5" })
    .then((r) => r)
  await wait(200)
  await sendUdp(codec.encode({ ownId: "ms", remoteId: "5", packetId: "a1", dataType: "analog", value: 1 }).buffer, port)
  const res = await pending
  assert.ok(Date.now() - started < 2000, "Antwort kam zu spät")
  assert.deepStrictEqual(res.body.map((e) => e.packetId), ["a1"])
})

test("in-Node ohne Paket-ID gibt alle Eingänge als Objekt aus", async () => {
  const port = await freePort()
  await load([cfgNode, inNode], [
    { id: "c1", type: "loxone-ici-config", listenPort: port, bindAddress: "127.0.0.1", ownId: "nr", miniserverId: "ms1" },
    { id: "n1", type: "loxone-ici-in", server: "c1", packetId: "", onlyChange: true, wires: [["h1"]] },
    { id: "h1", type: "helper" }
  ])
  const msgs = []
  helper.getNode("h1").on("input", (m) => msgs.push(m))
  await wait(50)
  const pkt = (id, type, v) => codec.encode({ ownId: "ms1", remoteId: "nr", packetId: id, dataType: type, value: v }).buffer
  await sendUdp(pkt("10", "digital", true), port)
  await sendUdp(pkt("temp", "analog", 21.5), port)
  await sendUdp(pkt("10", "digital", true), port) // unverändert
  await sendUdp(pkt("10", "digital", false), port)
  await wait(200)
  assert.strictEqual(msgs.length, 3)
  assert.deepStrictEqual(msgs[1].payload, { 10: true, temp: 21.5 })
  assert.deepStrictEqual(msgs[2].payload, { 10: false, temp: 21.5 })
  assert.strictEqual(msgs[2].changed, "10")
  assert.deepStrictEqual(msgs[2].dataTypes, { 10: "digital", temp: "analog" })
  assert.strictEqual(msgs[2].topic, undefined)
  const status = helper.getNode("n1").status.lastCall.args[0]
  // Schlüssel, den der Editor in seiner Sprache anzeigt ("verbunden"/"connected")
  assert.strictEqual(status.text, "loxone-ici-in.status.connected")
})

test("out-Node sendet mehrere Werte aus Objekt und Array", async () => {
  const port = await freePort()
  const sock = dgram.createSocket("udp4")
  const packets = []
  sock.on("message", (b) => packets.push(codec.decode(b)))
  await new Promise((r) => sock.bind(port, "127.0.0.1", r))
  try {
    await load([cfgNode, outNode], [
      { id: "c1", type: "loxone-ici-config", host: "127.0.0.1", port, miniserverId: "ms1", ownId: "nr" },
      { id: "o1", type: "loxone-ici-out", server: "c1", packetId: "", dataType: "msg", repeat: 0 }
    ])
    const o1 = helper.getNode("o1")
    o1.receive({ payload: { 10: false, temp: 21.5 }, dataTypes: { 10: "digital", temp: "analog" } })
    await wait(200)
    o1.receive({ payload: [{ packetId: "txt", value: "hallo", dataType: "text" }, { id: "an", value: 3 }] })
    await wait(200)
    const byId = Object.fromEntries(packets.map((p) => [p.packetId, p]))
    assert.strictEqual(packets.length, 4)
    assert.strictEqual(byId["10"].dataType, "digital")
    assert.strictEqual(byId["10"].value, false)
    assert.strictEqual(byId.temp.value, 21.5)
    assert.strictEqual(byId.txt.value, "hallo")
    assert.strictEqual(byId.an.value, 3)
  } finally {
    sock.close()
  }
})

test("out-Node mit msg.topic sendet ein Objekt als Einzelwert (z. B. RGBW)", async () => {
  const port = await freePort()
  const sock = dgram.createSocket("udp4")
  const packets = []
  sock.on("message", (b) => packets.push(codec.decode(b)))
  await new Promise((r) => sock.bind(port, "127.0.0.1", r))
  try {
    await load([cfgNode, outNode], [
      { id: "c1", type: "loxone-ici-config", host: "127.0.0.1", port, miniserverId: "ms1", ownId: "nr" },
      { id: "o1", type: "loxone-ici-out", server: "c1", packetId: "", dataType: "rgbw", repeat: 0 }
    ])
    helper.getNode("o1").receive({ topic: "lamp", payload: { red: 10, green: 20, blue: 30, white: 0 } })
    await wait(200)
    assert.strictEqual(packets.length, 1)
    assert.strictEqual(packets[0].packetId, "lamp")
    assert.strictEqual(packets[0].dataType, "rgbw")
  } finally {
    sock.close()
  }
})

test("Konfiguration bereinigt die Miniserver-Adresse", () => {
  const { normalizeHost } = require("../nodes/loxone-ici-config.js")
  assert.strictEqual(normalizeHost("http://192.168.178.40/"), "192.168.178.40")
  assert.strictEqual(normalizeHost(" 192.168.178.40:80 "), "192.168.178.40")
  assert.strictEqual(normalizeHost("miniserver.local"), "miniserver.local")
  assert.strictEqual(normalizeHost("fe80::1"), "fe80::1")
})

test("out-Node: Zahl als msg.topic und übersetzte Fehlermeldung", async () => {
  const port = await freePort()
  const sock = dgram.createSocket("udp4")
  const packets = []
  sock.on("message", (b) => packets.push(codec.decode(b)))
  await new Promise((r) => sock.bind(port, "127.0.0.1", r))
  try {
    await load([cfgNode, outNode], [
      { id: "c1", type: "loxone-ici-config", host: "http://127.0.0.1/", port, miniserverId: "ms1", ownId: "nr" },
      { id: "o1", type: "loxone-ici-out", server: "c1", packetId: "", dataType: "analog", repeat: 0 }
    ])
    const o1 = helper.getNode("o1")
    o1.receive({ topic: 10, payload: 7 })
    await wait(200)
    assert.strictEqual(packets.length, 1)
    assert.strictEqual(packets[0].packetId, "10")
    const err = new Promise((r) => o1.on("call:error", (call) => r(call.args[0])))
    o1.receive({ topic: "x", payload: "keine zahl" })
    const e = await err
    const text = String(e && e.message ? e.message : e)
    assert.ok(!text.includes("loxone-ici-out.codec"), text)
    assert.ok(text.includes("keine zahl"), text)
  } finally {
    sock.close()
  }
})

test("in-Node zeigt offline, Hinweis bei falscher ID und wieder verbunden", async () => {
  inNode._setTimings(300, 50)
  try {
    const port = await freePort()
    await load([cfgNode, inNode], [
      { id: "c1", type: "loxone-ici-config", listenPort: port, bindAddress: "127.0.0.1", ownId: "nodered", miniserverId: "ms" },
      { id: "n1", type: "loxone-ici-in", server: "c1", packetId: "", wires: [[]] }
    ])
    const n1 = helper.getNode("n1")
    const last = () => n1.status.lastCall.args[0].text
    await wait(500)
    assert.strictEqual(last(), "loxone-ici-in.status.offline")
    const pkt = (target) => codec.encode({ ownId: "ms", remoteId: target, packetId: "10", dataType: "digital", value: true }).buffer
    await sendUdp(pkt("node_red"), port)
    await wait(150)
    assert.strictEqual(last(), "loxone-ici-in.status.wrongId")
    assert.ok(n1.warn.called)
    await sendUdp(pkt("nodered"), port)
    await wait(100)
    assert.strictEqual(last(), "loxone-ici-in.status.connected")
  } finally {
    inNode._setTimings(30000, 5000)
  }
})

test("belegter Port wird automatisch erneut versucht", async () => {
  udp._setRetryMs(200)
  const port = await freePort()
  const blocker = dgram.createSocket("udp4")
  await new Promise((r) => blocker.bind(port, "127.0.0.1", r))
  try {
    await load([cfgNode, inNode], [
      { id: "c1", type: "loxone-ici-config", listenPort: port, bindAddress: "127.0.0.1" },
      { id: "n1", type: "loxone-ici-in", server: "c1", wires: [["h1"]] },
      { id: "h1", type: "helper" }
    ])
    const n1 = helper.getNode("n1")
    await wait(700)
    assert.strictEqual(n1.error.callCount, 1, "Fehler nur einmal melden")
    await new Promise((r) => blocker.close(r))
    const received = new Promise((r) => helper.getNode("h1").on("input", r))
    await wait(400)
    await sendUdp(codec.encode({ ownId: "ms", remoteId: "x", packetId: "a", dataType: "analog", value: 1 }).buffer, port)
    const msg = await received
    assert.deepStrictEqual(msg.payload, { a: 1 })
  } finally {
    udp._setRetryMs(10000)
  }
})
