# TNS-Namen

Offizielle l8db-Extension. Die Seitenleiste „TNS-Namen“ listet alle Einträge einer `tnsnames.ora` mit Host, Port und Service oder SID. Ein Klick auf einen Eintrag fragt Benutzer und Passwort ab und legt eine Oracle-Verbindung an. Die Verbindung nutzt den vollständigen Connect-Descriptor aus der Datei, also auch Adresslisten, Failover und TCPS, und funktioniert ohne `TNS_ADMIN`.

Berechtigungen: `filesystem` (Datei per Dialog wählen), `filesystem:extension-storage` (geladene Einträge merken) und `connections:write` (Verbindung anlegen). Das Passwort landet im OS-Schlüsselbund, nicht im Verbindungsstring.

Build: `bun run extension pack extention/tnsnames extention/tnsnames/l8db.tnsnames-1.0.0.l8db-extension`

Tests: `bun test tests/tnsnames-extension.test.ts`
