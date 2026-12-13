# node-red-contrib-loxone-ici

Node-RED-Nodes für die **Loxone Netzwerk-Intercommunication** (UDP). Damit tauscht Node-RED Werte mit einem Loxone Miniserver aus, so als wäre Node-RED ein weiterer Miniserver.

🇬🇧 [English version](README.md)

![loxone ici in- und out-Node in Node-RED](https://cdn.jsdelivr.net/npm/node-red-contrib-loxone-ici/docs/nodes.png)

Das Paketformat stammt aus der Bibliothek [loxone-ici](https://github.com/Multivit4min/loxone-intercommunication).

## Installation

Im Node-RED-Editor unter *Palette verwalten* nach `node-red-contrib-loxone-ici` suchen, oder im Node-RED-Benutzerordner (meist `~/.node-red`):

```
npm install node-red-contrib-loxone-ici
```

## Nodes

### Konfigurations-Node „Loxone Miniserver“

Hier wird die Verbindung zu einem Miniserver einmal hinterlegt. Du kannst beliebig viele davon anlegen (z. B. einen pro Miniserver) und sie in den in- und out-Nodes auswählen.

| Feld | Bedeutung |
|------|-----------|
| Miniserver-IP / Port | Adresse und UDP-Port, auf dem der Miniserver lauscht (Standard 61263). `http://` oder ein Pfad werden automatisch entfernt |
| Miniserver-ID | eigene ID des Miniservers in Loxone Config |
| Eigene ID | ID, unter der Node-RED in Loxone Config als Remote-System angelegt ist |
| Empfangsport | UDP-Port, den du in Loxone beim Remote-System Node-RED eingetragen hast |
| Bind-Adresse | am besten leer lassen (= alle Netzwerkkarten). Wenn gesetzt, muss es eine IP **dieses** Rechners sein, nicht die des Miniservers |

Eingehende Pakete werden nur angenommen, wenn sie von der eingetragenen Miniserver-ID kommen und an die eigene ID gerichtet sind (leere Felder = keine Prüfung).

### loxone ici in (Loxone → Node-RED)

| Feld | Bedeutung |
|------|-----------|
| Miniserver | Konfigurations-Node |
| Paket-ID | Paket-ID des Ausgangs in Loxone. Leer = alle |
| Nur bei Wertänderung | gleiche Werte (z. B. zyklische Wiederholungen) werden unterdrückt |

**Eingang visuell auswählen:** Solange der Bearbeitungsdialog des in-Nodes offen ist, lauscht er automatisch auf dem Empfangsport und zeigt alle empfangenen Pakete mit Typ, letztem Wert und Absender. Die Liste aktualisiert sich laufend. Die Liste ist nach Paket-ID sortiert und zeigt nur Pakete des im Konfigurations-Node eingestellten Miniservers (Miniserver-ID und eigene ID). Einträge, die länger als 60 s nicht mehr empfangen wurden, verschwinden. Ein Klick auf eine Zeile übernimmt die Paket-ID, die Zeile *alle Eingänge* leert das Feld.

Ausgabe:

```js
msg.payload   // Wert: boolean, number, string oder Objekt
msg.topic     // Paket-ID des Ausgangs in Loxone
msg.dataType  // digital | analog | text | t5 | rgbw | singlechannel | tunablewhite
msg.loxone    // { sourceId, targetId, address, port }
```

Ohne Paket-ID enthält jede Nachricht **alle** bisher empfangenen Eingänge als Objekt:

```js
msg.payload    // { "10": true, "temp": 21.5, ... }  → z. B. msg.payload["10"]
msg.changed    // Paket-ID, deren Wert gerade angekommen ist
msg.dataTypes  // { "10": "digital", "temp": "analog", ... }
msg.loxone     // { sourceId, targetId, address, port }
```

Kommt 30 s lang nichts vom Miniserver, zeigt der in-Node „offline – keine Daten vom Miniserver“ und springt bei neuen Daten automatisch zurück. Kommen Pakete an eine andere ID, zeigt er „Pakete für andere ID – IDs prüfen“. Ein belegter Port wird alle 10 s erneut geöffnet.

Mehrere in-Nodes mit demselben Port teilen sich intern einen UDP-Socket.

### loxone ici out (Node-RED → Loxone)

| Feld | Bedeutung |
|------|-----------|
| Miniserver | Konfigurations-Node |
| Paket-ID | Paket-ID des Eingangs in Loxone Config (max. 8 Zeichen). Leer = `msg.topic` (Text oder Zahl) |
| Datentyp | automatisch, aus `msg.dataType` oder fest |
| Wiederholen alle | letzter Wert wird zyklisch erneut gesendet (Standard 10 s, 0 = aus) |

Umwandlung von `msg.payload`:

| Datentyp | erlaubte Werte |
|----------|----------------|
| digital | `true`/`false`, `1`/`0`, `"on"`/`"off"`, `"ein"`/`"aus"` |
| analog | Zahl oder Zahl als Text (`"21,5"` geht auch) |
| text | beliebig, Objekte werden zu JSON |
| t5 | Bitmaske 0–31 (1 links oben, 2 rechts oben, 4 Mitte, 8 links unten, 16 rechts unten) oder `middle`, `left_upper`, … |
| rgbw | `{ red, green, blue, white, fadeTime }` (Farben 0–100, fadeTime in s) |
| singlechannel | Zahl 0–100 oder `{ channel, fadeTime }` |
| tunablewhite | `{ temperature, brightness, fadeTime }` |

Ungültige Werte erzeugen einen Fehler im Node (abfangbar mit einem *catch*-Node).

**Mehrere Werte auf einmal:** Sind Paket-ID im Node und `msg.topic` leer, darf `msg.payload` mehrere Werte enthalten:

```js
msg.payload = { "10": true, "temp": 21.5 }                     // Objekt nach Paket-ID
msg.payload = [ { packetId: "10", value: true, dataType: "digital" }, ... ]  // Array, dataType optional
```

Bei Datentyp *aus msg.dataType* darf `msg.dataType` bzw. `msg.dataTypes` ein Objekt je Paket-ID sein. Die Ausgabe eines in-Nodes ohne Paket-ID kann also direkt an einen out-Node gehen.

## Einrichtung in Loxone Config

1. Beim Miniserver die **Netzwerk-Intercommunication** aktivieren und dessen **eigene ID** festlegen (das ist die *Miniserver-ID* im Konfigurations-Node).
2. Ein **Remote-System** für Node-RED anlegen: IP-Adresse des Node-RED-Rechners, einen Port (das ist der *Empfangsport*) und eine ID (das ist die *Eigene ID*). Kein Passwort setzen.
3. **Loxone → Node-RED:** Ausgänge beim Remote-System anlegen. Deren Paket-IDs erscheinen im in-Node in der Liste.
4. **Node-RED → Loxone:** Eingänge beim Remote-System anlegen. Deren Paket-ID trägst du im out-Node als *Paket-ID* ein. Alternativ findet die Suche in Loxone Config die Pakete, die der out-Node sendet.

IDs und Paket-IDs dürfen höchstens 8 Zeichen lang sein.

## Docker / Home Assistant

Läuft Node-RED in einem Container, muss der UDP-Empfangsport freigegeben werden. Wichtig ist das **`/udp`**, ohne lauscht der Node zwar („wartet auf Daten“), bekommt aber nie ein Paket.

```yaml
# docker-compose.yml
services:
  node-red:
    ports:
      - "1880:1880"
      - "61263:61263/udp"   # Empfangsport aus dem Konfigurations-Node
```

Mit `docker run`: `-p 61263:61263/udp`. Beim Home-Assistant-Add-on den Port unter *Netzwerk* eintragen. Läuft Node-RED direkt auf Linux mit Firewall: `sudo ufw allow 61263/udp`.

Im Loxone-Remote-System gehört die IP des **Docker-Hosts** eingetragen, nicht die des Containers.

## Sprache

Die Nodes gibt es auf Deutsch und Englisch. Node-RED wählt die Sprache automatisch nach der Einstellung im Editor (Benutzereinstellungen → Sprache) bzw. des Browsers.

## Einschränkungen

- Verschlüsselte Intercommunication (Passwort in Loxone Config) wird noch nicht unterstützt. Der in-Node meldet solche Pakete mit einer Warnung.
- Die Liste im in-Node zeigt nur, was tatsächlich angekommen ist. Die Konfiguration des Miniservers selbst lässt sich über die Intercommunication nicht abfragen.

## Beispiel

Unter *Importieren → Beispiele → node-red-contrib-loxone-ici* gibt es einen Beispiel-Flow.

## Entwicklung

```
npm install
npm test
```

Neue Version: `version` in `package.json` erhöhen, pushen, dann einen Tag `vX.Y.Z` pushen (`git tag v0.5.1 && git push origin v0.5.1`). Eine GitHub-Action testet, veröffentlicht auf npm und legt das GitHub-Release an.

## Lizenz

MIT
