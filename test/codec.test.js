"use strict"
const test = require("node:test")
const assert = require("node:assert")
const codec = require("../lib/codec")

// Beispielpaket aus PROTOCOL.md (analog, own "server", target "remote", id "analog")
const SAMPLE = Buffer.from(
  "9e00000000000000736572766572000000726" +
  "56d6f746500000061" + "6e616c6f6700000008000100000020d26ff0bf", "hex")

test("dekodiert das Beispielpaket aus PROTOCOL.md", () => {
  const p = codec.decode(SAMPLE)
  assert.strictEqual(p.kind, "io")
  assert.strictEqual(p.sourceId, "server")
  assert.strictEqual(p.targetId, "remote")
  assert.strictEqual(p.packetId, "analog")
  assert.strictEqual(p.dataType, "analog")
  assert.strictEqual(typeof p.value, "number")
})

test("erkennt verschlüsselte und Status-Pakete", () => {
  assert.strictEqual(codec.decode(Buffer.from([0x9f, 0, 0])).kind, "encrypted")
  assert.strictEqual(codec.decode(Buffer.from([0x8d, 0, 0])).kind, "status")
  assert.strictEqual(codec.decode(Buffer.from([0x9e, 0, 0])).kind, "unknown")
  assert.strictEqual(codec.decode(Buffer.alloc(0)).kind, "unknown")
})

test("Hin- und Rückweg für alle Datentypen", () => {
  const cases = [
    ["digital", "ein", true],
    ["digital", 0, false],
    ["analog", "21,5", 21.5],
    ["text", "Hallo Welt", "Hallo Welt"],
    ["t5", "middle", { button: 4 }],
    ["t5", { button: 24 }, { button: 24 }],
    ["rgbw", { red: 100, green: 50, blue: 0, white: 10, fadeTime: 1.5 }, { red: 100, green: 50, blue: 0, white: 10, fadeTime: 1.5, bits: 0 }],
    ["singlechannel", 42, { channel: 42, fadeTime: 0 }],
    ["tunablewhite", { temperature: 2700, brightness: 80, fadeTime: 2 }, { temperature: 2700, brightness: 80, fadeTime: 2 }]
  ]
  for (const [dataType, input, expected] of cases) {
    const { buffer } = codec.encode({ ownId: "nodered", remoteId: "ms1", packetId: "x1", dataType, value: input })
    const p = codec.decode(buffer)
    assert.strictEqual(p.kind, "io", dataType)
    assert.strictEqual(p.sourceId, "nodered")
    assert.strictEqual(p.targetId, "ms1")
    assert.strictEqual(p.packetId, "x1")
    assert.strictEqual(p.dataType, dataType)
    assert.deepStrictEqual(p.value, expected, dataType)
  }
})

test("auto erkennt den Typ aus dem Wert", () => {
  assert.strictEqual(codec.encode({ ownId: "a", remoteId: "b", packetId: "c", dataType: "auto", value: true }).dataType, "digital")
  assert.strictEqual(codec.encode({ ownId: "a", remoteId: "b", packetId: "c", dataType: "auto", value: 3 }).dataType, "analog")
  assert.strictEqual(codec.encode({ ownId: "a", remoteId: "b", packetId: "c", dataType: "auto", value: "x" }).dataType, "text")
})

test("lange Texte bekommen die richtige 2-Byte-Länge", () => {
  const text = "x".repeat(300)
  const { buffer } = codec.encode({ ownId: "a", remoteId: "b", packetId: "c", dataType: "text", value: text })
  assert.strictEqual(codec.decode(buffer).value, text)
})

test("Fehler bei ungültigen Werten und zu langen IDs", () => {
  assert.throws(() => codec.convertValue("analog", "abc"))
  assert.throws(() => codec.convertValue("digital", "vielleicht"))
  assert.throws(() => codec.convertValue("rgbw", { red: 150 }))
  assert.throws(() => codec.encode({ ownId: "a", remoteId: "b", packetId: "neunzeich", dataType: "analog", value: 1 }))
  assert.throws(() => codec.encode({ ownId: "a", remoteId: "b", packetId: "", dataType: "analog", value: 1 }))
})

test("Kopf ist byte-gleich mit loxone-ici für kurze Pakete", () => {
  const { LoxoneOutput, DATA_TYPE } = require("loxone-ici")
  const lib = new LoxoneOutput({ remoteSystem: { ownId: "nodered", remoteId: "ms1" }, packetId: "temp", type: DATA_TYPE.ANALOG, value: 21.5 }).toBuffer()
  const own = codec.encode({ ownId: "nodered", remoteId: "ms1", packetId: "temp", dataType: "analog", value: 21.5 }).buffer
  assert.ok(own.equals(lib))
})

test("decode verwirft beschädigte und unbekannte Pakete, ohne zu werfen", () => {
  const base = codec.encode({ ownId: "a", remoteId: "b", packetId: "p", dataType: "analog", value: 1.5 }).buffer
  const unknownType = Buffer.from(base)
  unknownType[37] = 9
  assert.strictEqual(codec.decode(unknownType).kind, "unknown")
  assert.strictEqual(codec.decode(base.subarray(0, base.length - 1)).kind, "unknown")
  for (let i = 0; i < 5000; i++) {
    const b = Buffer.from(base)
    b[8 + Math.floor(Math.random() * (b.length - 8))] = Math.floor(Math.random() * 256)
    const r = codec.decode(i % 3 ? b : b.subarray(0, 38 + (i % 8)))
    assert.ok(["io", "unknown"].includes(r.kind))
    if (r.kind === "io") assert.ok(r.dataType)
  }
})

test("Fehler tragen Code und Parameter zum Übersetzen", () => {
  try {
    codec.convertValue("analog", "abc")
    assert.fail("hätte werfen müssen")
  } catch (e) {
    assert.ok(e instanceof codec.CodecError)
    assert.strictEqual(e.code, "notANumber")
    assert.strictEqual(e.params.value, "abc")
  }
})
