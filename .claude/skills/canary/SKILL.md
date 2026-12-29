---
name: canary
description: Neue l8db-Canary-Version auslösen: CodeRabbit-Review über einen PR development → canary abwarten, canary per Fast-Forward auf development setzen, nach Bestätigung pushen und den Canary-Lauf verfolgen.
---

# l8db Canary

Jeder Push auf `canary` veröffentlicht über den Workflow **Release** ein GitHub-Pre-Release `vX.Y.Z-canary.N`. `X.Y.Z` ist die nächste stabile Version aus den Conventional Commits seit dem letzten stabilen Tag, `N` zählt je Zielversion hoch und beginnt bei einer neuen Zielversion wieder bei 1. Ohne `feat`/`fix`/`perf` seit dem letzten Canary wird nichts veröffentlicht. Canaries werden nie als „Latest“ markiert; nur Nutzer mit Update-Kanal Canary bekommen sie. Stabile Releases kommen danach mit `/release` aus `canary`. Details: `.github/RELEASING.md`.

Grundregeln:
- Der Arbeitsbaum in `/Users/leon/l8db` kann fremde, nicht committete Änderungen enthalten. Nie dort auschecken, stashen oder resetten. Gepusht wird per Refspec ohne Checkout, Prüfungen laufen in temporären Worktrees unter `/tmp`.
- `canary` bewegt sich nur per Fast-Forward auf `development`. Nie force-pushen, nie direkt auf `canary` committen.
- Der Push veröffentlicht sofort. Erst nach ausdrücklicher Bestätigung des Nutzers pushen.

## Ablauf

1. Stand prüfen:
   ```bash
   git fetch origin --prune --tags
   gh run list --workflow release.yml --branch canary --limit 3
   git log --oneline --no-merges origin/canary..origin/development
   git log --oneline origin/development..origin/canary
   git status -sb
   ```
   - Gibt es `origin/canary` noch nicht (erster Lauf), `origin/main` statt `origin/canary` für die Commit-Liste nehmen. Der Push legt den Branch an.
   - Commits, die nur auf `canary` liegen: abbrechen und melden. `canary` muss ein Vorfahre von `development` sein.
   - Keine neuen Commits auf `development`: nichts zu tun, Ende.
   - Ist das lokale `development` dem Remote voraus, nachfragen, ob diese Commits zuerst gepusht werden sollen.
   - Läuft gerade ein Canary-Lauf, melden. Ein neuer Push wartet, bis er fertig ist.
2. Version mit derselben Logik wie der Workflow berechnen:
   ```bash
   GITHUB_REF_NAME=canary node .github/scripts/release-plan.mjs origin/development
   ```
   - `Release vX.Y.Z-canary.N (previous vA.B.C)`: diese Version entsteht.
   - `No release: skip`: seit dem letzten Canary nichts mit Release-Wirkung. Melden und nur auf ausdrücklichen Wunsch trotzdem pushen; der Lauf endet dann ohne Release.
   - Fehler `… has commits missing on canary`: Ein Hotfix auf `main` fehlt in `development`. Zuerst `origin/main` nach `development` mergen (Hotfix-Abschnitt in `/release`), dann `/canary` neu starten.
   - Fehler `NEW badges are stale since vX.Y.Z`: Nach dem letzten stabilen Release wurden die NEW-Badges nicht fortgeschrieben. In `src/lib/new-features.ts` die Werte aus der Meldung eintragen (`pin to` und `set to`), auf `development` committen, dann `/canary` neu starten.
3. CI des Ziel-Commits prüfen:
   ```bash
   gh run list --workflow ci.yml --branch development --commit "$(git rev-parse origin/development)" --limit 1 --json status,conclusion,url
   ```
   - `failure`: nicht pushen, Fehler melden.
   - Läuft noch oder fehlt: melden. Pushen ist trotzdem möglich, weil der Canary-Lauf die schnelle CI vor der Veröffentlichung selbst ausführt. Breite Browser-/Integrations-/Performance-Prüfungen sind erst für Stable verpflichtend.
4. CodeRabbit-Review über einen PR `development` → `canary`:
   ```bash
   gh pr list --base canary --head development --state open --json number,url
   gh pr create --base canary --head development --title "canary: vX.Y.Z-canary.N" --body "CodeRabbit-Review vor dem Canary-Push."
   ```
   - Gibt es den PR schon, ihn wiederverwenden. Neue Commits reviewt CodeRabbit von selbst (`.coderabbit.yaml`); startet nach einigen Minuten nichts, den Review per Kommentar `@coderabbitai review` anstoßen.
   - CodeRabbit reviewt kostenlos höchstens 100 Dateien pro PR. Meldet es „Too many files“, das Review an Zwischen-Commits teilen. Diese Schleife nennt die Schnitte:
     ```bash
     base=origin/canary; prev=
     for c in $(git rev-list --reverse --first-parent origin/canary..origin/development); do
       if [ -n "$prev" ] && [ "$(git diff --name-only $base...$c | wc -l)" -gt 100 ]; then echo "$prev"; base=$prev; fi
       prev=$c
     done
     ```
     Je Schnitt einen Branch pushen (`git push origin <commit>:refs/heads/review/canary-1`, dann `-2` …) und PRs als Kette öffnen: `review/canary-1` → `canary`, `review/canary-2` → `review/canary-1`, zuletzt `development` → letzter Review-Branch. Der PR `development` → `canary` bleibt offen. Ein einzelner Commit mit über 100 Dateien lässt sich so nicht prüfen: dem Nutzer melden. Die Review-PRs nie mergen und nach Schritt 6 ihre Branches löschen (`git push origin --delete review/canary-1`).
   - Für jeden Review-PR (bei geteiltem Review jeden PR der Kette) auf den Status-Check `CodeRabbit` warten (in T3 Code mit `watch_pull_request`, sonst `gh pr checks <nr> --watch`). Er wird auch grün, wenn das Review übersprungen wurde oder das Limit erreicht ist: Im Kommentar von CodeRabbit prüfen, dass der aktuelle Commit wirklich reviewt wurde. Kostenlos ist etwa ein Review pro Stunde; bei „Review limit reached“ nennt der Kommentar die Wartezeit, danach mit `@coderabbitai review` neu anstoßen. Danach die Review-Kommentare lesen: `gh api repos/{owner}/{repo}/pulls/<nr>/comments` und `gh pr view <nr> --comments`.
   - Jedes Finding im Code prüfen. Berechtigte Findings normal auf `development` beheben und `/canary` neu starten. Den Rest mit einem Satz Begründung verwerfen.
   - Den PR nie über GitHub mergen. Der Fast-Forward-Push in Schritt 6 schließt ihn automatisch als gemergt.
5. Dem Nutzer melden: erwartete Version, Highlights aus `feat`/`fix`/`perf`, CI-Status und das CodeRabbit-Ergebnis (Findings mit Bewertung). Auf Bestätigung warten.
6. Nach Bestätigung pushen und den Lauf nennen:
   ```bash
   git push origin origin/development:refs/heads/canary
   gh run list --workflow release.yml --branch canary --limit 1
   ```
   Lehnt GitHub den Push ab (kein Fast-Forward), nicht forcen, sondern melden. Erscheint nach einer Minute kein Lauf, den Workflow manuell starten: `gh workflow run release.yml --ref canary`. Das passiert, wenn der Push keine geänderten Dateien enthält, etwa beim Anlegen von `canary` ohne neue Commits; dann greift der Filter `paths-ignore` und kein Push-Lauf startet.

Schlägt ein Canary-Lauf fehl, den Fix normal auf `development` committen und erneut `/canary` ausführen. Der Entwurf des fehlgeschlagenen Laufs wird ersetzt; haben sich nur build-neutrale Dateien geändert, übernimmt der neue Lauf dessen Kompilate.
