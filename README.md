# node-red-contrib-loxone-ici

Node-RED nodes for **Loxone Network Intercommunication** (UDP). Node-RED exchanges values with a Loxone Miniserver as if it were another Miniserver.

🇩🇪 [Deutsche Version](README.de.md)

![loxone ici in and out nodes in Node-RED](https://cdn.jsdelivr.net/npm/node-red-contrib-loxone-ici/docs/nodes.png)

The packet format is based on the library [loxone-ici](https://github.com/Multivit4min/loxone-intercommunication).

## Installation

In the Node-RED editor open *Manage palette* and search for `node-red-contrib-loxone-ici`, or run this in your Node-RED user directory (usually `~/.node-red`):

```
npm install node-red-contrib-loxone-ici
```

## Nodes

### Configuration node "Loxone Miniserver"

Stores the connection to one Miniserver. You can create as many as you like (e.g. one per Miniserver) and pick them in the in and out nodes.

| Field | Meaning |
|-------|---------|
| Miniserver IP / port | address and UDP port the Miniserver listens on (default 61263). `http://` or a path are removed automatically |
| Miniserver ID | the Miniserver's own ID in Loxone Config |
| Own ID | ID of the remote system for Node-RED in Loxone Config |
| Listen port | UDP port you entered for the Node-RED remote system in Loxone Config |
| Bind address | best left empty (= all network interfaces). If set, it must be an IP of **this** computer, not of the Miniserver |

Incoming packets are only accepted if they come from the configured Miniserver ID and are addressed to the own ID (empty fields = no check).

### loxone ici in (Loxone → Node-RED)

| Field | Meaning |
|-------|---------|
| Miniserver | configuration node |
| Packet ID | packet ID of the output in Loxone. Empty = all |
| Only on change | identical values (e.g. cyclic repeats) are suppressed |

**Pick inputs visually:** while the edit dialog of the in node is open, it listens on the listen port and lists all received packets with type, last value and sender. The list updates continuously, is sorted by packet ID and only shows packets of the Miniserver set in the configuration node (Miniserver ID and own ID). Entries not received for more than 60 s disappear. Click a row to take its packet ID; the row *all inputs* clears the field.

Output:

```js
msg.payload   // value: boolean, number, string or object
msg.topic     // packet ID of the output in Loxone
msg.dataType  // digital | analog | text | t5 | rgbw | singlechannel | tunablewhite
msg.loxone    // { sourceId, targetId, address, port }
```

Without a packet ID every message contains **all** inputs received so far as an object:

```js
msg.payload    // { "10": true, "temp": 21.5, ... }  → e.g. msg.payload["10"]
msg.changed    // packet ID whose value just arrived
msg.dataTypes  // { "10": "digital", "temp": "analog", ... }
msg.loxone     // { sourceId, targetId, address, port }
```

If nothing arrives from the Miniserver for 30 s, the in node shows "offline – no data from Miniserver" and recovers automatically. Packets for another ID show "packets for another ID – check IDs". A busy port is retried every 10 s.

Several in nodes with the same port share one UDP socket.

### loxone ici out (Node-RED → Loxone)

| Field | Meaning |
|-------|---------|
| Miniserver | configuration node |
| Packet ID | packet ID of the input in Loxone Config (max. 8 characters). Empty = `msg.topic` (text or number) |
| Data type | automatic, from `msg.dataType` or fixed |
| Repeat every | the last value is resent cyclically (default 10 s, 0 = off) |

Conversion of `msg.payload`:

| Data type | allowed values |
|-----------|----------------|
| digital | `true`/`false`, `1`/`0`, `"on"`/`"off"` |
| analog | number or number as text (`"21,5"` works too) |
| text | anything, objects become JSON |
| t5 | bitmask 0–31 (1 left upper, 2 right upper, 4 middle, 8 left lower, 16 right lower) or `middle`, `left_upper`, … |
| rgbw | `{ red, green, blue, white, fadeTime }` (colours 0–100, fadeTime in s) |
| singlechannel | number 0–100 or `{ channel, fadeTime }` |
| tunablewhite | `{ temperature, brightness, fadeTime }` |

Invalid values raise an error in the node (can be handled with a *catch* node).

**Several values at once:** if the node's packet ID and `msg.topic` are empty, `msg.payload` may contain several values:

```js
msg.payload = { "10": true, "temp": 21.5 }                     // object by packet ID
msg.payload = [ { packetId: "10", value: true, dataType: "digital" }, ... ]  // array, dataType optional
```

With data type *from msg.dataType*, `msg.dataType` or `msg.dataTypes` may be an object per packet ID. So the output of an in node without packet ID can go straight into an out node.

## Setup in Loxone Config

1. Enable **Network Intercommunication** on the Miniserver and set its **own ID** (this is the *Miniserver ID* in the configuration node).
2. Add a **remote system** for Node-RED: IP address of the Node-RED computer, a port (this is the *listen port*) and an ID (this is the *own ID*). Do not set a password.
3. **Loxone → Node-RED:** add outputs to the remote system. Their packet IDs appear in the list of the in node.
4. **Node-RED → Loxone:** add inputs to the remote system and enter their packet ID in the out node. Alternatively the search in Loxone Config finds the packets the out node sends.

IDs and packet IDs may be at most 8 characters long.

## Docker / Home Assistant

If Node-RED runs in a container, the UDP listen port has to be published. The **`/udp`** matters: without it the node is listening ("waiting for data") but never receives a packet.

```yaml
# docker-compose.yml
services:
  node-red:
    ports:
      - "1880:1880"
      - "61263:61263/udp"   # listen port from the configuration node
```

With `docker run`: `-p 61263:61263/udp`. For the Home Assistant add-on, add the port under *Network*. Node-RED directly on Linux with a firewall: `sudo ufw allow 61263/udp`.

In the Loxone remote system enter the IP of the **Docker host**, not of the container.

## Language

The nodes are available in English and German. Node-RED picks the language from the editor setting (User settings → Language) or the browser.

## Limitations

- Encrypted intercommunication (password set in Loxone Config) is not supported yet. The in node shows a warning for such packets.
- The list in the in node only shows what has actually been received. The Miniserver's configuration cannot be read through intercommunication.

## Example

*Import → Examples → node-red-contrib-loxone-ici* contains an example flow.

## Development

```
npm install
npm test
```

New version: raise `version` in `package.json`, push, then push a tag `vX.Y.Z` (`git tag v0.5.1 && git push origin v0.5.1`). A GitHub Action runs the tests, publishes to npm and creates the GitHub release.

## License

MIT
