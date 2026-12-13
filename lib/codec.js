"use strict"

/**
 * Kodierung/Dekodierung der Loxone-Intercommunication-UDP-Pakete.
 * Das eigentliche Paketformat kommt aus der Bibliothek "loxone-ici".
 */
const { LoxoneInput, LoxoneOutput, DATA_TYPE } = require("loxone-ici")

const PACKET_IO = 0x9e
const PACKET_IO_ENCRYPTED = 0x9f
const PACKET_STATUS = 0x8d
const MAX_ID_BYTES = 8

/** Namen der Datentypen, wie sie im Editor und in msg.dataType erscheinen */
const TYPE_NAMES = {
  [DATA_TYPE.DIGITAL]: "digital",
  [DATA_TYPE.ANALOG]: "analog",
  [DATA_TYPE.TEXT]: "text",
  [DATA_TYPE.T5]: "t5",
  [DATA_TYPE.SmartActuatorRGBW]: "rgbw",
  [DATA_TYPE.SmartActuatorSingleChannel]: "singlechannel",
  [DATA_TYPE.SmartActuatorTunableWhite]: "tunablewhite"
}
const TYPES_BY_NAME = Object.fromEntries(Object.entries(TYPE_NAMES).map(([k, v]) => [v, Number(k)]))

/** T5: Float64 mit Bitmaske der gedrückten Tasten (bestätigt durch Live-Mitschnitte von lox-nexus) */
const T5_BUTTONS = {
  none: 0,
  left_upper: 1,
  right_upper: 2,
  middle: 4,
  left_lower: 8,
  right_lower: 16
}

/**
 * Fehler mit Code und Parametern, damit die Nodes die Meldung übersetzen können
 * (Schlüssel loxone-ici-out.codec.<code>). message ist die deutsche Standardmeldung.
 */
class CodecError extends Error {
  constructor(code, params, message) {
    super(message)
    this.code = code
    this.params = params || {}
  }
}

/** prüft eine ID (ownId, miniserverId, packetId) auf die erlaubte Länge */
function validateId(id, label) {
  if (typeof id !== "string") throw new CodecError("idMissing", { label }, `${label} fehlt`)
  const bytes = Buffer.byteLength(id, "utf8")
  if (bytes > MAX_ID_BYTES) {
    throw new CodecError("idTooLong", { label, id, max: MAX_ID_BYTES }, `${label} "${id}" ist zu lang (höchstens ${MAX_ID_BYTES} Zeichen)`)
  }
  return id
}

function isValidId(id) {
  return typeof id === "string" && Buffer.byteLength(id, "utf8") <= MAX_ID_BYTES
}

/**
 * Dekodiert ein empfangenes UDP-Paket.
 * @returns {{kind:"io", sourceId, targetId, packetId, type, dataType, value} | {kind:"encrypted"} | {kind:"status"} | {kind:"unknown"}}
 */
function decode(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 1) return { kind: "unknown" }
  const control = buffer.readUInt8(0)
  if (control === PACKET_IO_ENCRYPTED) return { kind: "encrypted" }
  if (control === PACKET_STATUS) return { kind: "status" }
  if (control !== PACKET_IO || buffer.length < 38) return { kind: "unknown" }

  // beschädigte oder unbekannte Pakete nie als Wert weitergeben
  if (!TYPE_NAMES[buffer.readUInt8(37)]) return { kind: "unknown" }
  let packet
  let value
  try {
    packet = new LoxoneInput(buffer)
    if (38 + packet.payloadLength > buffer.length) return { kind: "unknown" }
    if (packet.type === DATA_TYPE.T5) {
      if (packet.payloadLength < 8) return { kind: "unknown" }
      value = { button: buffer.readDoubleLE(38) }
    } else {
      value = packet.payload.value
    }
  } catch (e) {
    return { kind: "unknown" }
  }
  return {
    kind: "io",
    sourceId: packet.sourceId,
    targetId: packet.targetId,
    packetId: packet.packetId,
    type: packet.type,
    dataType: TYPE_NAMES[packet.type],
    value: Buffer.isBuffer(value) ? Array.from(value) : value
  }
}

function toNumber(value, label) {
  if (typeof value === "boolean") return value ? 1 : 0
  const n = typeof value === "string" ? Number(value.trim().replace(",", ".")) : Number(value)
  if (value === "" || value === null || value === undefined || !Number.isFinite(n)) {
    throw new CodecError("notANumber", { label, value: String(value) }, `${label}: "${value}" ist keine Zahl`)
  }
  return n
}

function inRange(n, min, max, label) {
  if (n < min || n > max) {
    throw new CodecError("outOfRange", { label, min, max, value: n }, `${label} muss zwischen ${min} und ${max} liegen (ist ${n})`)
  }
  return n
}

const TRUE_STRINGS = ["true", "on", "1", "ein", "an", "ja", "yes"]
const FALSE_STRINGS = ["false", "off", "0", "aus", "nein", "no", ""]

function toDigital(value) {
  if (typeof value === "boolean") return value
  if (typeof value === "number") return value !== 0
  if (typeof value === "string") {
    const s = value.trim().toLowerCase()
    if (TRUE_STRINGS.includes(s)) return true
    if (FALSE_STRINGS.includes(s)) return false
  }
  throw new CodecError("notDigital", { value: String(value) }, `"${value}" ist kein gültiger Digitalwert (erlaubt: true/false, 1/0, on/off, ein/aus)`)
}

function parseObject(value) {
  if (typeof value === "string") {
    try { return JSON.parse(value) } catch (e) { /* unten behandelt */ }
  }
  return value
}

function fade(obj) {
  const f = obj.fadeTime === undefined ? 0 : toNumber(obj.fadeTime, "fadeTime")
  return inRange(f, 0, 6553.5, "fadeTime")
}

/** wandelt einen beliebigen Eingangswert in den Wert für den gewählten Datentyp */
function convertValue(typeName, value) {
  switch (typeName) {
    case "digital": return toDigital(value)
    case "analog": return toNumber(value, "value")
    case "text":
      if (value === null || value === undefined) return ""
      return typeof value === "object" ? JSON.stringify(value) : String(value)
    case "t5": {
      const v = parseObject(value)
      if (v && typeof v === "object") return { button: inRange(Math.round(toNumber(v.button, "button")), 0, 31, "button") }
      if (typeof v === "string" && T5_BUTTONS[v.trim().toLowerCase()] !== undefined) {
        return { button: T5_BUTTONS[v.trim().toLowerCase()] }
      }
      return { button: inRange(Math.round(toNumber(v, "value")), 0, 31, "value") }
    }
    case "rgbw": {
      const v = parseObject(value)
      if (!v || typeof v !== "object") throw new CodecError("rgbwObject", {}, "RGBW erwartet ein Objekt { red, green, blue, white, fadeTime }")
      const c = (k) => inRange(Math.round(toNumber(v[k] === undefined ? 0 : v[k], k)), 0, 100, k)
      return { red: c("red"), green: c("green"), blue: c("blue"), white: c("white"), fadeTime: fade(v), bits: 0 }
    }
    case "singlechannel": {
      const v = parseObject(value)
      if (v && typeof v === "object") {
        return { channel: inRange(Math.round(toNumber(v.channel, "channel")), 0, 100, "channel"), fadeTime: fade(v) }
      }
      return { channel: inRange(Math.round(toNumber(v, "value")), 0, 100, "value"), fadeTime: 0 }
    }
    case "tunablewhite": {
      const v = parseObject(value)
      if (!v || typeof v !== "object") throw new CodecError("tunableWhiteObject", {}, "Tunable White erwartet ein Objekt { temperature, brightness, fadeTime }")
      return {
        temperature: inRange(Math.round(toNumber(v.temperature, "temperature")), 0, 65535, "temperature"),
        brightness: inRange(Math.round(toNumber(v.brightness, "brightness")), 0, 100, "brightness"),
        fadeTime: fade(v)
      }
    }
    case "auto": {
      const v = parseObject(value)
      const guessed = LoxoneOutput.getTypeDataFromValue(v)
      return convertValue(TYPE_NAMES[guessed.type], v)
    }
    default:
      throw new CodecError("unknownType", { type: String(typeName) }, `unbekannter Datentyp "${typeName}"`)
  }
}

/** ermittelt bei "auto" den Datentyp aus dem (bereits konvertierten) Wert */
function resolveTypeName(typeName, value) {
  if (typeName !== "auto") return typeName
  return TYPE_NAMES[LoxoneOutput.getTypeDataFromValue(parseObject(value)).type]
}

/**
 * Erzeugt ein Ausgangspaket (0x9E).
 * @param {{ownId:string, remoteId:string, packetId:string, dataType:string, value:any}} opts
 */
function encode({ ownId, remoteId, packetId, dataType, value }) {
  validateId(ownId || "", "ownId")
  validateId(remoteId || "", "miniserverId")
  validateId(packetId, "packetId")
  if (!packetId) throw new CodecError("idMissing", { label: "packetId" }, "packetId fehlt")
  const typeName = resolveTypeName(dataType, value)
  const converted = convertValue(typeName, value)
  const type = TYPES_BY_NAME[typeName]
  // Nutzdaten kodiert loxone-ici; den Kopf bauen wir selbst, weil die Bibliothek
  // die Länge nur als 1 Byte schreibt (laut Protokoll 2 Bytes LE, Texte > 255 Bytes).
  let payload
  if (type === DATA_TYPE.T5) {
    payload = Buffer.alloc(8)
    payload.writeDoubleLE(converted.button, 0)
  } else {
    payload = LoxoneOutput.createPayloadBuffer({ type, value: converted })
  }
  const header = Buffer.alloc(38)
  header.writeUInt8(PACKET_IO, 0)
  Buffer.from(ownId || "", "utf8").copy(header, 8, 0, 8)
  Buffer.from(remoteId || "", "utf8").copy(header, 17, 0, 8)
  Buffer.from(packetId, "utf8").copy(header, 26, 0, 8)
  header.writeUInt16LE(payload.length, 35)
  header.writeUInt8(type, 37)
  const buffer = Buffer.concat([header, payload])
  return { buffer, value: converted, dataType: typeName }
}

module.exports = {
  CodecError,
  decode,
  encode,
  convertValue,
  validateId,
  isValidId,
  TYPE_NAMES,
  TYPES_BY_NAME,
  T5_BUTTONS,
  MAX_ID_BYTES
}
