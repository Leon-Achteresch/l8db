# l8db Community Extensions

Mit Community Extensions können externe Entwickler l8db erweitern, ohne den Anwendungscode zu ändern. Diese Anleitung beschreibt die implementierte Extension API v1.3. Alle Ergänzungen in v1.1, v1.2 und v1.3 sind additiv: Mit `engines.api: ^1.0.0` gebaute Extensions laufen unverändert weiter. Community Extensions sind unabhängig von PostgreSQL-Servererweiterungen.

## Schnellstart

Voraussetzungen: Bun ab Version 1.3 und eine l8db-Version mit dem Community-Extension-Host.

Im l8db-Repository:

```sh
bun install
bun run extension pack examples/hello-extension ./community.hello-1.0.0.l8db-extension
```

In den Einstellungen den Bereich für Community Extensions öffnen:

1. **Paket installieren** auswählen und die erzeugte `.l8db-extension`-Datei öffnen.
2. Herausgeber und angeforderte Berechtigungen prüfen.
3. Für das Beispiel `database:read` freigeben und **Aktivieren** anklicken.
4. **Hello: Greet** ausführen. Die Extension wird bei Bedarf geladen und zeigt eine Benachrichtigung.
5. Eine Datenbank auswählen. Das Beispiel protokolliert das Ereignis in den Extension-Logs.

Mit **Deaktivieren** werden Ressourcen freigegeben. **Neu laden** erzeugt eine frische Runtime. **Deinstallieren** entfernt Paket, Einstellungen und eigenen Extension-Speicher.

## Eigenes Projekt erstellen

```text
my-extension/
  src/extension.ts
  package.json
  l8db-extension.json
  tsconfig.json
  assets/
  dist/extension.js
```

`assets/` ist optional. `dist/extension.js` wird vom SDK erzeugt. Ein vollständiges Beispiel liegt unter [examples/hello-extension](examples/hello-extension).

Die öffentlichen Pakete sind:

- `@l8db/extension-api@1.0.0`: TypeScript-Typen, Manifest-Validierung und JSON Schema.
- `@l8db/extension-sdk@1.0.0`: CLI für Build, Validierung, Entwicklung und Paketierung.

Die Implementierung veröffentlicht diese Pakete nicht automatisch bei npm. Bis zur Veröffentlichung können Maintainer aus den Verzeichnissen `packages/extension-api` und `packages/extension-sdk` jeweils `npm pack` ausführen und die Tarballs verteilen. Beim SDK führt `prepack` den Build aus; die ausgelieferte CLI enthält die gemeinsame Validierungslogik und hat keine Runtime-Abhängigkeit auf das unveröffentlichte API-Paket.

In einem unabhängigen Projekt:

```sh
bun add -d /pfad/l8db-extension-api-1.0.0.tgz /pfad/l8db-extension-sdk-1.0.0.tgz typescript
```

Nach einer Veröffentlichung in einer npm-Registry können stattdessen die Paketnamen verwendet werden:

```sh
bun add -d @l8db/extension-api@^1 @l8db/extension-sdk@^1 typescript
```

Für `package.json` eignen sich diese Scripts:

```json
{
  "scripts": {
    "build": "l8db-extension build .",
    "typecheck": "tsc --noEmit",
    "dev": "l8db-extension dev .",
    "pack": "l8db-extension pack ."
  }
}
```

Die lokalen `file:`-Abhängigkeiten des Repository-Beispiels müssen beim Kopieren in ein unabhängiges Projekt durch Tarball-Pfade oder veröffentlichte Paketversionen ersetzt werden.

Eine passende `tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2020",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true
  },
  "include": ["src"]
}
```

## Manifest

Jede Extension benötigt eine `l8db-extension.json`:

```json
{
  "id": "community.hello",
  "name": "Hello l8db",
  "version": "1.0.0",
  "description": "Beispiel für Commands, Events, Ansichten und Konfiguration",
  "publisher": "community",
  "engines": {
    "l8db": ">=0.1.0 <2.0.0",
    "api": "^1.0.0"
  },
  "main": "./dist/extension.js",
  "activationEvents": ["onCommand:hello.greet", "onCommand:hello.inspect", "onDatabaseOpen", "onView:hello.overview"],
  "permissions": ["database:read"],
  "contributes": {
    "commands": [
      { "id": "hello.greet", "title": "Hello: Greet" },
      { "id": "hello.inspect", "title": "Hello: Inspect Active Database" }
    ],
    "views": [{ "id": "hello.overview", "title": "Hello Overview", "location": "sidebar" }],
    "statusBar": [{ "id": "hello.status", "alignment": "right", "priority": 10 }],
    "menus": [{ "command": "hello.inspect", "location": "view/title", "view": "hello.overview" }],
    "configuration": {
      "hello.enabled": {
        "type": "boolean",
        "default": true,
        "description": "Begrüßung anzeigen"
      }
    }
  }
}
```

Die ID hat das Format `publisher.name`, verwendet Kleinbuchstaben, Ziffern und Bindestriche und ist höchstens 160 Zeichen lang. Der Herausgeber muss zum ID-Präfix passen. `main` bezeichnet einen sicheren relativen JavaScript-Pfad.

`version`, `engines.l8db` und optionale `dependencies` verwenden SemVer beziehungsweise npm-SemVer-Bereiche. `engines.api` akzeptiert `^1.0.0`, `^1.1.0`, `^1.2.0` oder `^1.3.0`; ohne Angabe wird `^1.0.0` ergänzt. v1.1-Funktionen (Ansichten, Panels, Statusleiste, Abfragen, Netzwerk, Prozesse und Dialoge), v1.2-Funktionen (Editor-Werkzeugleiste und Namespace `editor`) sowie v1.3-Funktionen (Ordnerzugriff, Tabs öffnen, KI-Übergabe, Maskierung, Navigationsleiste) stehen jeder Extension zur Verfügung, sobald der Host sie bereitstellt; das Manifest muss dafür keine neue API-Version deklarieren. Inkompatible Extensions werden nicht aktiviert. Die App-Version kommt aus der bestehenden Versionsverwaltung des Projekts; API und SDK sind unabhängig davon versioniert.

Abhängigkeiten werden als ID-Version-Mapping angegeben:

```json
{
  "dependencies": {
    "community.helper": "^1.0.0"
  }
}
```

Abhängigkeiten müssen installiert und aktiviert sein. Sie werden vor der abhängigen Extension geladen. Fehlende oder inkompatible Abhängigkeiten und Zyklen führen zu einem Fehler der betroffenen Extension. Die Installation von Abhängigkeiten erfolgt ausdrücklich, nicht automatisch.

Das [JSON Schema](packages/extension-api/schema.json) unterstützt Editoren. Die [Runtime-Validierung](packages/extension-api/src/manifest.ts) prüft zusätzlich SemVer, Pfade, doppelte IDs und Command-Verweise. Ein `onCommand:`-Ereignis muss auf einen deklarierten Command zeigen, ein `onView:`-Ereignis auf eine deklarierte Ansicht. Menüeinträge müssen auf deklarierte Commands zeigen; Einträge für `view/title` und `view/item` zusätzlich auf eine deklarierte Ansicht.

`capabilities` deklariert Allowlisten für besonders sensible Zugriffe und wird vom Host erzwungen:

```json
{
  "capabilities": {
    "network": { "hosts": ["example.com", "*.example.org"] },
    "process": { "commands": ["tool"] }
  }
}
```

Netzwerk-Hosts dürfen ein führendes `*.` als Wildcard und einen Port enthalten. Prozessnamen sind reine Basisnamen ohne Pfadtrennzeichen und werden ohne Shell direkt gestartet. Anforderungen ohne passende Deklaration werden abgewiesen, auch bei erteilter Berechtigung.

## Entry Point und Extension Context

`src/extension.ts`:

```ts
import type { ExtensionContext, L8dbApi } from '@l8db/extension-api'

export function activate(context: ExtensionContext, api: L8dbApi) {
  context.subscriptions.push(
    api.commands.registerCommand('hello.greet', async () => {
      if (await api.configuration.get<boolean>('hello.enabled')) {
        await api.notifications.showInfo('Hello l8db')
      }
    })
  )

  context.subscriptions.push(
    api.commands.registerCommand('hello.inspect', async () => {
      const active = await api.database.getActive()
      if (!active) {
        await api.notifications.showWarning('Keine Datenbank ausgewählt')
        return
      }
      const result = await api.database.query('SELECT 1 AS value')
      await api.views.setTreeData('hello.overview', [{
        id: 'database',
        label: active.name,
        description: active.kind,
        children: result.rows.map((row, index) => ({ id: `row-${index}`, label: JSON.stringify(row) })),
      }])
      await api.statusBar.set('hello.status', { text: `${active.name}: ${result.rows.length} Zeilen` })
    })
  )

  context.subscriptions.push(
    api.events.onDatabaseOpened(async database => {
      api.logger.info(`Datenbank geöffnet: ${database.name}`)
      await api.statusBar.set('hello.status', { text: database.name })
    })
  )

  context.subscriptions.push(
    api.events.onDatabaseClosed(async () => {
      await api.statusBar.hide('hello.status')
    })
  )

  context.subscriptions.push(
    api.configuration.onDidChange(event => {
      api.logger.info(`Konfiguration geändert: ${event.keys.join(', ')}`)
    })
  )
}

export function deactivate() {}
```

`activate(context, api)` ist erforderlich, `deactivate()` optional. Der Context enthält `extensionId`, `extensionPath`, `storagePath` und `subscriptions`. Die beiden Pfade sind virtuelle Identitäten und geben keinen nativen Dateisystemzugriff frei.

Commands und Event-Abonnements werden automatisch nachverfolgt. Eigene Ressourcen können über `context.subscriptions` ergänzt werden. Ein Disposable hat eine synchrone Methode `dispose()` und sollte mehrfach aufgerufen werden können, ohne unerwünschte Nebenwirkungen auszulösen.

Das SDK bündelt TypeScript und browserfähige Abhängigkeiten in einen einzelnen CommonJS-Entry-Point. Entwickler schreiben normale ES-Modul-Exports. Der Import der API-Typen wird beim Build entfernt. Node-Built-ins, ungebündelte Module und nachzuladende Chunks werden nicht unterstützt.

## Öffentliche API

Die vollständigen Verträge stehen in [packages/extension-api/src/index.ts](packages/extension-api/src/index.ts).

| API | Funktion |
| --- | --- |
| `commands.registerCommand(id, handler)` | Einen im Manifest deklarierten Command registrieren; liefert ein Disposable. |
| `commands.executeCommand(id, payload?)` | Einen Command einer aktiven Extension ausführen. Fremde Extensions müssen als Abhängigkeit deklariert sein. |
| `commands.getCommands()` | Alle registrierten Commands mit Titel und Eigentümer lesen. |
| `commands.setChecked(commandId, editorId, checked)` | An/Aus-Zustand eines eigenen `editor/toolbar`-Eintrags für genau diesen Editor setzen (ab v1.2). |
| `editor.getText(editorId)` | `{ text, version }` eines offenen Editors lesen; benötigt `editor:read` (ab v1.2). |
| `editor.onDidChangeText(listener)` | Textänderungen aller offenen Editoren abonnieren; der Listener erhält nur `{ editorId, version }`, nie den Text; benötigt `editor:read`. |
| `editor.setHiddenRanges(editorId, version, ranges)` | Zeilenbereiche `{ startLine, endLine }` (1-basiert, einschließlich) in der Ansicht ausblenden; benötigt `editor:read`. |
| `editor.clearHiddenRanges(editorId)` | Eigene ausgeblendete Bereiche wieder einblenden; benötigt `editor:read`. |
| `events.onDatabaseOpened(listener)` | Öffnen einer aktiven Datenbankauswahl abonnieren; benötigt `database:read`. |
| `events.onDatabaseClosed(listener)` | Schließen der vorherigen Datenbankauswahl abonnieren; benötigt `database:read`. |
| `events.onActiveDatabaseChanged(listener)` | Wechsel der aktiven Datenbankauswahl (`DatabaseInfo` oder `null`) abonnieren; benötigt `database:read`. |
| `database.getActive()` | `{ connectionId, name, kind }` oder `null` lesen; benötigt `database:read`. |
| `database.query(sql, params?)` | SQL über die aktive Verbindung ausführen; benötigt `database:read`, für schreibende Statements zusätzlich `database:write`. Lesemodus-Verbindungen lehnen Schreibzugriffe ab. |
| `database.redact(text)` | Text nach den Redaction-Regeln der aktiven Verbindung (MCP-Maskierung, maskierte Spalten als `spalte : wert`) und dem Geheimnis-Filter maskieren; benötigt `database:read` (ab v1.3). |
| `ai.ask(prompt, { send? })` | Prompt an den KI-Assistenten übergeben; `send: true` sendet sofort, sonst wird er nur in den Eingabebereich gelegt. Der Host maskiert den Text vorher wie `database.redact`; benötigt `ai` (ab v1.3). |
| `network.fetch(url, options?)` | HTTP(S)-Anfrage mit Timeout und 1-MiB-Antwortlimit; benötigt `network` und einen Eintrag in `capabilities.network.hosts`. |
| `secrets.get/set/delete(key)` | Eigene Geheimnisse im OS-Schlüsselbund speichern; benötigt `filesystem:extension-storage`. |
| `clipboard.readText()` / `clipboard.writeText(value)` | Zwischenablage lesen oder schreiben; benötigt `clipboard:read` beziehungsweise `clipboard:write`. |
| `workspace.showOpenDialog/showSaveDialog` | Dateidialog öffnen und den gewählten Pfad für diese Sitzung freigeben; benötigt `filesystem`. |
| `workspace.showFolderDialog(title?)` | Ordner per Dialog wählen und dauerhaft für die Extension freigeben (bis `revokeFolder` oder Deinstallation); benötigt `filesystem` (ab v1.3). |
| `workspace.grantedFolders()` / `workspace.revokeFolder(path)` | Freigegebene Ordner lesen beziehungsweise eine Freigabe entziehen; benötigt `filesystem` (ab v1.3). |
| `workspace.listDirectory(path, { pattern?, recursive?, limit? })` | Die neuesten passenden Einträge in einem freigegebenen Ordner auflisten (Muster mit `*`/`?`, mehrere mit `;`, höchstens 5000 Ergebnisse, Tiefe 6). Über alle Fenster und Extensions laufen bis zu vier Scans gleichzeitig. Insgesamt sind bis zu 64 Anfragen zugelassen, davon warten weitere bis zu sechs Sekunden auf einen freien Platz. Sobald ein Scan läuft, endet er nach spätestens zwei Sekunden oder bei mehr als 50.000 geprüften Einträgen mit einem Fehler. Benötigt `filesystem` (ab v1.3). |
| `workspace.stat(path)` / `workspace.readFileRange(path, offset, length)` | Dateistatus beziehungsweise einen Byte-Bereich (Base64, höchstens 4 MiB) aus einem freigegebenen Ordner lesen, etwa für Streaming und Tail großer Dateien. `readTextFile` akzeptiert ebenfalls Pfade in freigegebenen Ordnern (ab v1.3). |
| `workspace.open(target)` | Einen l8db-Tab öffnen. `{ kind: "routine", schema, name, type?, line?, member? }` öffnet Oracle-Packages, -Prozeduren oder -Funktionen an einer Zeile. `{ kind: "table", schema, table, filter?, view? }` öffnet eine Tabelle oder View. `{ kind: "query", sql, title? }` öffnet den SQL-Editor ohne Ausführung. `{ kind: "jobs" }` öffnet den Jobs-Tab auf Verbindungen mit `scheduler_jobs`. Benötigt `database:read` und eine aktive Verbindung (ab v1.3). |
| `workspace.readTextFile/writeTextFile` | Datei lesen oder schreiben, nur für per Dialog freigegebene Pfade; benötigt `filesystem`. |
| `process.run(command, options?)` | Erlaubt gelistetes Programm ohne Shell starten, mit Timeout und Ausgabelimit; benötigt `process:execute` und einen Eintrag in `capabilities.process.commands`. |
| `process.start(command, options?)` | Startet ein gelistetes Programm in einem Pseudo-Terminal für interaktive Abfragen. Die Sitzung bietet `write(data)`, `read(timeoutMs?)` (liefert `{ output, exited, status }`) und `stop()`; `timeoutMs` begrenzt die Laufzeit (höchstens 10 Minuten). Gleiche Freigaben wie `process.run`. |
| `window.showQuickPick(items, options?)` | Auswahl- oder Mehrfachauswahldialog anzeigen. |
| `window.showInputBox(options?)` | Texteingabedialog anzeigen, optional als Passwortfeld. |
| `window.showInformationMessage/showWarningMessage/showErrorMessage(message, ...actions)` | Meldung mit Aktionsknöpfen anzeigen; liefert die gewählte Aktion. |
| `views.setTreeData(viewId, items)` | Baum einer deklarierten Ansicht ersetzen (maximal 500 Knoten, Tiefe 8). Knoten können per `command` und `commandArguments` Commands auslösen. |
| `views.reveal(viewId)` | Ansicht aktivieren; Extensions mit passendem `onView:`-Ereignis werden geladen. |
| `statusBar.set(itemId, update)` / `statusBar.hide(itemId)` | Deklarierten Statusleisteneintrag setzen oder ausblenden. |
| `panels.open(panelId, html?)` / `panels.close(panelId)` | Deklariertes Panel als Arbeitsbereich-Tab mit eigenem HTML öffnen oder schließen. Klassische Inline-Skripte laufen in Dokumentreihenfolge vor `DOMContentLoaded`. Datenblöcke wie `<script type="application/json">` bleiben im Dokument. `let` und `const` gelten jeweils im Skriptblock. Globale Werte lassen sich über `globalThis` teilen. Die Panel-Sandbox sperrt direkte Netzwerk-APIs, Prefetch und WebRTC. |
| `panels.reveal(panelId)` | Ein geöffnetes Panel als aktiven Tab anzeigen (ab v1.3). |
| Menüort `navigation` | Ein Eintrag in `contributes.menus` mit `"location": "navigation"` zeigt den Command als Icon in der Navigationsleiste. Das Icon ist das `icon` des Commands (z. B. `scroll-text`, `database`, `terminal`, `search`, sonst ein Puzzle-Symbol) (ab v1.3). |
| `panels.postMessage(panelId, message)` / `panels.onDidReceiveMessage(panelId, listener)` | Nachrichten zwischen Extension und Panel-Webview austauschen. |
| `configuration.get<T>(key)` | Eigene deklarierte Einstellung lesen, mit Manifest-Default als Rückfallwert. |
| `configuration.onDidChange(listener)` | Änderungen der eigenen Einstellungen abonnieren. |
| `notifications.showInfo/showWarning/showError(message, ...actions)` | Eine Meldung in l8db anzeigen; mit Aktionen liefert sie die gewählte Aktion. |
| `assets.readText(path)` | Eine UTF-8-Datei aus dem eigenen Paket lesen. |
| `storage.get(key)` / `storage.set(key, value)` | Eigenen persistenten JSON-Speicher verwenden; benötigt `filesystem:extension-storage`. |
| `logger.info/warn/error(message)` | Der Extension zugeordnete Logs schreiben. |

Command- und Konfigurations-IDs sind global eindeutig und werden bereits bei der Discovery reserviert. Das gilt auch für Ansichten, Panels und Statusleisteneinträge. Doppelte Registrierungen werden abgewiesen. Alle Commands erscheinen in der Befehlspalette, außer sie sind ausschließlich über `menus` an anderen Orten platziert. Die Aktivierung wartet auf die Bestätigung der API-Registrierungen durch den Host.

Transportwerte müssen JSON-kompatibel sein. Verbindungsstrings, Passwörter, interne Singleton-Instanzen, Datenbankadapter und Tauri-Handles werden nicht ausgegeben. `database:read` erlaubt Auswahlmetadaten, Auswahlereignisse und lesende Abfragen; schreibende Statements erfordern zusätzlich `database:write`.

### Editor-Werkzeugleiste und ausgeblendete Zeilen (v1.2)

Ein Menüeintrag mit `"location": "editor/toolbar"` erscheint in der Werkzeugleiste des Query-Editors und der Quelltextansichten von Package Spec, Package Body, Funktionen und Prozeduren. Der Command erhält `{ editorId, editorKind, connectionKind }` mit `editorKind` aus `query`, `package-spec`, `package-body`, `function` und `procedure`; der Text wird nicht mitgegeben. Mit `commands.setChecked` wird der Eintrag zum Umschalter.

- `editorId` gilt, solange dieser Editor offen ist. Wechselt der Tab oder wird er geschlossen, verwirft der Host ausgeblendete Bereiche und Schalterzustand; spätere Aufrufe melden `EditorNotFoundError`, nur `clearHiddenRanges` bleibt dann wirkungslos.
- Jede Textänderung erhöht `version`. `setHiddenRanges` mit veralteter `version` scheitert mit `StaleEditorVersionError`; dann Text neu lesen und neu rechnen.
- Ändert sich der Text, verwirft der Host alle ausgeblendeten Bereiche und meldet `onDidChangeText`.
- Bereiche müssen ganzzahlig sein, im Dokument liegen und mindestens eine Zeile sichtbar lassen; höchstens 10.000 pro Aufruf. Verstöße melden `ProtocolError`.
- Ausblenden betrifft nur die Ansicht. Ausführen, Kompilieren, Speichern, Kopieren und Formatieren verwenden weiter den vollständigen Text. An jeder Stelle steht eine Marke „⋯ n Zeilen ausgeblendet“, die der Nutzer per Klick aufklappt. Ein Bereich, in dem der Cursor steht oder in den er springt (Suche, Fehlerposition), wird sofort eingeblendet; die Extension erfährt davon nichts und blendet nach der nächsten Textänderung neu aus.
- Wird die Extension deaktiviert, entfernt oder stürzt sie ab, blendet der Host alles wieder ein.

```ts
import type { EditorContext, ExtensionContext, L8dbApi } from "@l8db/extension-api";

export function activate(context: ExtensionContext, api: L8dbApi) {
  const active = new Set<string>();
  const hide = async (editorId: string) => {
    const { text, version } = await api.editor.getText(editorId);
    const lines = text.split("\n");
    const ranges = [];
    for (let index = 0; index < lines.length; index++) {
      if (!/^\s*DBMS_OUTPUT\.PUT_LINE\(/i.test(lines[index])) continue;
      let end = index;
      while (end < lines.length - 1 && !lines[end].includes(";")) end++;
      ranges.push({ startLine: index + 1, endLine: end + 1 });
      index = end;
    }
    try {
      await api.editor.setHiddenRanges(editorId, version, ranges);
    } catch (error) {
      if (!String(error).includes("StaleEditorVersionError")) throw error;
    }
  };
  context.subscriptions.push(api.commands.registerCommand("logs.toggle", async (payload) => {
    const { editorId } = payload as unknown as EditorContext;
    const on = !active.delete(editorId);
    if (on) {
      active.add(editorId);
      await hide(editorId);
    } else await api.editor.clearHiddenRanges(editorId);
    await api.commands.setChecked("logs.toggle", editorId, on);
  }));
  context.subscriptions.push(api.editor.onDidChangeText(({ editorId }) => {
    if (active.has(editorId)) return hide(editorId);
  }));
}
```

```json
{
  "engines": { "l8db": ">=0.1.0 <2.0.0", "api": "^1.2.0" },
  "activationEvents": ["onCommand:logs.toggle"],
  "permissions": ["editor:read"],
  "contributes": {
    "commands": [{ "id": "logs.toggle", "title": "Logs ausblenden", "icon": "eye-off" }],
    "menus": [{ "command": "logs.toggle", "location": "editor/toolbar" }]
  }
}
```

Datenbankereignisse beschreiben die aktive Auswahl im Workspace, nicht den Zustand einer Serververbindung oder externe Datenänderungen. Record-Created/Updated/Deleted-Events sind nicht implementiert, weil dafür zunächst ein einheitlicher Core-Vertrag für bestätigte Änderungen über Provider, Transaktionen und rohe SQL-Abfragen benötigt wird.

## Konfiguration

`contributes.configuration` unterstützt `boolean`, `string` und `number` mit einem Default desselben Typs. Optional schränkt `enum` die zulässigen Werte ein:

```json
{"mode": {"type": "string", "default": "a", "enum": ["a", "b"]}}
```

Im Extension-Bereich der Einstellungen werden Overrides als JSON gespeichert:

```json
{"hello.enabled": false}
```

Unbekannte Schlüssel und falsche Typen werden abgewiesen. Extensions lesen ausschließlich ihre eigenen deklarierten Einstellungen.

## Lifecycle und Aktivierung

```text
discovered → validated → loaded → activated → deactivated
                        ↘ failed
```

Fehler können auch bei Validierung, Aktivierung oder Runtime-Ausfällen zum Zustand `failed` führen. Status und Fehler sind über den Manager abfragbar und im Extension-Bereich sichtbar.

- `onStartup`: Aktivierung nach dem Core-Start.
- `onDatabaseOpen`: Aktivierung beim Wechsel der aktiven Datenbankauswahl.
- `onCommand:<commandId>`: Deklaration einer verzögerten Command-Aktivierung.
- `onView:<viewId>`: Aktivierung beim Öffnen einer deklarierten Ansicht.

Führt der Host einen Command einer noch nicht aktiven Extension aus, aktiviert er zuerst dessen Eigentümer. Gleichzeitige Aktivierungsanforderungen teilen sich einen laufenden Vorgang. Während `activate()` dürfen Extensions ihre eigenen Commands noch nicht über `executeCommand()` aufrufen.

Neue Installationen sind deaktiviert und haben keine Freigaben. Beim App-Neustart werden Pakete, Aktivierungsflags, Freigaben und Einstellungen wiederhergestellt. Beim Deaktivieren werden `deactivate()` aufgerufen, Ressourcen freigegeben und der Worker beendet. Das gilt auch bei fehlerhafter oder hängender Bereinigung. Beim Stoppen einer Abhängigkeit werden deren aktive abhängige Extensions ebenfalls gestoppt.

## Berechtigungen und Isolation

Eine Manifest-Anforderung ist keine Freigabe. Nutzer wählen unterstützte Berechtigungen beim Aktivieren aus. Änderungen der Freigaben stoppen die laufende Runtime. Jeder API-Aufruf wird im Host geprüft; Speicherzugriffe werden zusätzlich in Rust anhand der gespeicherten Freigaben geprüft.

| Berechtigung | Umfang |
| --- | --- |
| `database:read` | Datenbankauswahl-Metadaten, Auswahlereignisse und lesende SQL-Abfragen |
| `database:write` | Schreibende SQL-Statements über die aktive Verbindung |
| `network` | HTTP(S)-Anfragen an deklarierte `capabilities.network.hosts`; ohne Deklaration gesperrt |
| `filesystem:extension-storage` | Eigener JSON-Speicher und eigene Geheimnisse im Schlüsselbund |
| `filesystem` | Dateidialoge sowie Lese-/Schreibzugriff auf per Dialog freigegebene Pfade; Lesen, Auflisten und Byte-Bereiche in per Ordnerdialog freigegebenen Ordnern |
| `clipboard:read` / `clipboard:write` | Lesen beziehungsweise Schreiben der Zwischenablage |
| `process:execute` | Start deklarierter `capabilities.process.commands` ohne Shell, mit Timeout und Ausgabelimit |
| `editor:read` | Vollständiger Text aller offenen Query-Editoren und Objektquelltexte, einschließlich darin stehender Passwörter und Daten, sowie das Ausblenden von Zeilen in der Ansicht |
| `ai` | Prompts an den KI-Assistenten übergeben (maskiert) |

Extensions laufen in einem eigenen Worker innerhalb eines Sandbox-Iframes mit isoliertem Ursprung. Sie erhalten weder DOM- noch Node- oder Tauri-Zugriff. Der Host stellt eine private RPC-Verbindung mit einer expliziten Methodenliste bereit. Pro Aufruf gilt ein Timeout von zehn Sekunden; die Runtime begrenzt eingehende Nachrichten auf 500 pro Sekunde und Extension. Logs werden mit der Extension-ID versehen; die letzten 300 Einträge bleiben im Speicher.

Diese Lösung bietet Browser-Isolation, keine OS-Prozesssandbox. Hoher Speicherverbrauch und Fehler der Browser-Engine können die Anwendung weiterhin beeinträchtigen. Harte CPU-/Speicherquoten und ein nativer Hostprozess sind nicht implementiert. Das Runtime-Interface ermöglicht einen späteren Austausch der Implementierung.

Herausgeberangaben sind selbst deklariert. Es gibt keine Paketsignaturen, verifizierten Publisher, automatischen Update-Abruf oder Marketplace-Moderation. Herkunft und gegebenenfalls separat veröffentlichte Prüfsummen sollten vor der Installation geprüft werden.

## Lokale Entwicklung

Im l8db-Repository:

```sh
bun run extension dev examples/hello-extension
```

Im unabhängigen Projekt:

```sh
bunx l8db-extension dev .
```

Der Befehl baut und validiert die Extension. Anschließend in l8db **Entwicklungsordner laden** auswählen. Nach einer Codeänderung erneut bauen und **Neu laden** anklicken. Das liest Code und Assets direkt aus dem Entwicklungsordner, ohne ein neues Paket zu installieren.

Manifest-Änderungen erfordern eine Neuinstallation, damit Contributions und Berechtigungen erneut geprüft werden. Beim App-Neustart wird der installierte Snapshot verwendet; **Neu laden** aktualisiert die Entwicklungsdateien. Ein automatischer Dateiwächter ist nicht enthalten.

Wer die Scripts direkt im Repository-Beispiel verwendet, baut zuerst die SDK-Binärdatei:

```sh
bun --cwd packages/extension-sdk run build
```

Der Root-Befehl `bun run extension` führt den SDK-Quellcode direkt aus und benötigt diesen vorbereitenden Schritt nicht. Verwaltungsvorgänge wie Installation und Deinstallation erfolgen in der Desktop-Oberfläche; eine zusätzliche native App-CLI wurde nicht eingeführt.

## Paketierung, Installation und Updates

```sh
bunx l8db-extension build .
bunx l8db-extension validate .
bunx l8db-extension pack .
```

`.l8db-extension` ist ein unkomprimiertes UTF-8-JSON-Paket mit `format: 1`, einem Manifest und einem `files`-Mapping aus relativen Pfaden auf Dateiinhalte. Es unterstützt höchstens 256 Dateien und 8 MiB Paketgröße. Assets sind UTF-8-Text, etwa JSON, SVG oder Hilfetexte; beliebige Binärdateien sind in Format 1 nicht unterstützt.

Die Paketdateien werden nicht in frei wählbare native Pfade entpackt. Absolute Pfade, Parent-Traversal und reservierte Windows-Pfade werden abgewiesen. Entwicklungsimporte verhindern ein Entkommen aus dem Projektverzeichnis über Symlinks.

Die Ablage erfolgt im Tauri-App-Data-Verzeichnis unter:

```text
community-extensions/<publisher.name>/
  package.json
  storage.json
```

`package.json` enthält Paket, Einstellungen und Freigaben. `storage.json` wird bei Speicherzugriffen angelegt. Der eigene Speicher ist auf 1 MiB begrenzt; Schlüssel verwenden Buchstaben, Ziffern, `_` und `-` und sind höchstens 80 Zeichen lang. Installation und Dateiersetzung verwenden temporäre Ablagen und Rename; Schreibvorgänge werden serialisiert.

Installationen über eine vorhandene ID werden abgewiesen. Für einen Versionswechsel gibt es **Aktualisieren** auf der Extension-Karte: Es nimmt ein `.l8db-extension`-Paket mit derselben ID und einer höheren Version. `storage.json`, Freigaben und Konfiguration bleiben erhalten; Freigaben und Konfigurationswerte, die das neue Manifest nicht mehr deklariert, werden verworfen. Neu angeforderte Berechtigungen sind nach dem Update nicht automatisch erteilt und müssen über **Freigaben anwenden** bestätigt werden. Downgrades und gleiche Versionen werden abgewiesen; für Entwicklungsordner gilt weiterhin **Neu laden**. Automatische Update-Prüfungen und Datenmigrationen sind nicht implementiert.

## Veröffentlichung

1. Eine stabile Publisher-/Extension-ID wählen und die Extension-Version nach SemVer erhöhen.
2. App-/API-Kompatibilität, Abhängigkeiten und tatsächlich benötigte Berechtigungen deklarieren.
3. Typecheck, Validierung und Tests ausführen; Installation, Aktivierung und Deaktivierung in l8db prüfen.
4. Mit `l8db-extension pack .` das Paket erzeugen.
5. Das Paket beispielsweise als GitHub-Release mit Quellcode, Lizenz, Changelog und Prüfsumme veröffentlichen.
6. Nutzer laden die Datei herunter und installieren sie lokal in l8db.

Eine Veröffentlichung der SDK-/API-Pakete in npm erfolgt separat durch den Registry-Inhaber, beispielsweise mit `npm publish --access public` aus dem jeweiligen Paketverzeichnis. Die Implementierung nimmt keine Veröffentlichung vor.

Ein öffentlicher Marketplace ist nicht enthalten. Die öffentliche Schnittstelle `ExtensionRegistryProvider` definiert `search`, `get` und `download`. Künftige Registry-Provider können Pakete an `installExtension()` liefern, ohne den lokalen Manager an ein bestimmtes Backend zu koppeln.

## Architektur und Kompatibilität

```text
l8db Core
  → ExtensionManager / Registries / PermissionManager
    → ExtensionLoader → ExtensionRuntime
      → SandboxRuntime → Worker → Public API v1.3 → Extension
    → ExtensionStorage → zentrale Tauri-Bridge → Rust-App-Data-Speicher
```

Die Infrastruktur liegt unter [src/lib/extensions](src/lib/extensions), der native Speicher in [src-tauri/src/community_extensions.rs](src-tauri/src/community_extensions.rs). Die bestehende Tauri-Bridge, React-Kontext, Zustand-Auswahlabonnements und Sonner-Meldungen verbinden den Host mit l8db. Community Extensions importieren ausschließlich die öffentliche API und ihre eigenen gebündelten Abhängigkeiten.

Änderungen innerhalb API v1.x sollen additiv bleiben. Inkompatible Änderungen benötigen eine neue API-Hauptversion, passende Manifest-Kompatibilität und eine entsprechende Runtime. Interne Host-Klassen dürfen nicht über das öffentliche Paket exportiert werden.

## Tests

```sh
bun run test
npx tsc -p tsconfig.app.json --noEmit
cargo test --manifest-path src-tauri/Cargo.toml --lib community_extensions::tests
L8DB_EXTENSION_BROWSER=chrome bun test tests/extension-browser.test.ts
bunx playwright install webkit
L8DB_EXTENSION_BROWSER=webkit bun test tests/extension-browser.test.ts
```

Die reguläre Suite prüft Domain-Logik und SDK; der Browser-Test ist standardmäßig übersprungen und wird mit der Umgebungsvariable aktiviert. `chrome` verwendet eine installierte Google-Chrome-Version, `webkit` die Playwright-WebKit-Installation.

Die Tests prüfen unter anderem Discovery, Validierung, Installation, Deinstallation, Aktivierung, Commands, Events, Berechtigungen, Versionsbereiche, Ressourcenfreigabe, Fehlerisolation sowie das SDK außerhalb des Repositories. Die echten Browser-Tests prüfen außerdem CSP-Sperren und das Beenden einer Endlosschleife. Das ersetzt keine Zertifizierung aller Tauri-/WebView-Versionen und Betriebssysteme.
