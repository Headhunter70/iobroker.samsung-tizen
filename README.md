# ioBroker-Adapter für Samsung Tizen TVs

Steuert einen Samsung-TV im lokalen Netz: an/aus, Lautstärke, Apps, Tasten.
Getestet mit einem QN85B (Modell 2022).

## Wege zum TV

| Weg | Port | Wofür | Kopplung |
|---|---|---|---|
| REST | 8001 | Status, Apps starten | nein |
| UPnP | 9197 | Lautstärke, Stumm | nein |
| WebSocket (TLS) | 8002 | Tasten, Ausschalten, Kanal | ja |
| Wake-on-LAN | – | Einschalten | nein |

## Installation

```bash
cd /opt/iobroker
iobroker url https://github.com/Headhunter70/iobroker.samsung-tizen
iobroker add samsung-tizen
```

## Einstellungen

| Feld | Beschreibung |
|---|---|
| IP-Adresse | am besten im Router fest vergeben |
| Port | `8002` |
| MAC-Adresse | nur zum Einschalten nötig |
| Name | steht in der Anfrage am TV |
| Token | wird automatisch eingetragen |
| Abfrage-Intervall | in Sekunden, mindestens 5 |

**Kopplung:** Beim ersten Tastendruck fragt der TV nach, dort „Zulassen“ wählen.
Das Token wird gespeichert und die Instanz startet einmal neu.

## Datenpunkte

| Datenpunkt | Typ | Schreibbar | Beschreibung |
|---|---|---|---|
| `power` | boolean | ja | an/aus, bestätigt erst bei der nächsten Abfrage |
| `volume` | number | ja | 0–100 |
| `mute` | boolean | ja | Stumm |
| `channel` | number | ja | Kanal über Zifferntasten |
| `launchApp` | string | ja | App-Name aus der Liste unten oder App-ID |
| `apps.*` | button | ja | App starten |
| `sendKey` | string | ja | z. B. `KEY_HOME` |
| `keys.KEY_*` | button | ja | einzelne Tasten |
| `currentApp` | string | nein | sichtbare App, nur Apps aus der Liste unten |
| `info.*` | – | nein | erreichbar, Modell, Name, Betriebssystem |

## Apps

| Datenpunkt | App-ID |
|---|---|
| `apps.cinema` | `TBKC000001.ToubkalCinema` (eigene App) |
| `apps.plex` | `3201512006963` |
| `apps.youtube` | `111299001912` |
| `apps.netflix` | `3201907018807` |
| `apps.prime` | `3201910019365` |
| `apps.disney` | `3202204027038` |
| `apps.spotify` | `3201606009684` |

App-IDs können je nach Modell und Region abweichen. Ist eine App nicht
installiert, steht das als Warnung im Log.

## Beispiele

```javascript
setState('samsung-tizen.0.power', true);
setState('samsung-tizen.0.volume', 20);
setState('samsung-tizen.0.launchApp', 'youtube');
setState('samsung-tizen.0.keys.KEY_HOME', true);
```

## Probleme

- **Lässt sich nicht einschalten:** MAC-Adresse prüfen und am TV „Einschalten mit Mobilgerät“ aktivieren (Netzwerk → Experteneinstellungen).
- **Tasten werden abgelehnt:** Token im Formular leeren, Gerät in der Geräteliste am TV entfernen, neu koppeln.
- **Plötzlich nicht erreichbar:** Meist hat der TV eine neue IP-Adresse bekommen.

## Änderungen

### 0.2.1
- Weckpaket wird bis zu 30 s wiederholt, bis der TV an ist

### 0.2.0
- Kopplung über den verschlüsselten Port, Token wird gespeichert
- Einstellungen aus dem Formular werden wirklich verwendet
- Apps starten und sichtbare App anzeigen
- Lautstärke und Stumm lesen und setzen
- Standby zählt nicht mehr als eingeschaltet

### 0.1.0
- Erste Version

## Lizenz

MIT, © 2026 Headhunter70
