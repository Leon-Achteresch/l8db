# Security Policy

## Supported Versions

| Version                                  | Supported          |
|------------------------------------------|--------------------|
| Latest stable release                    | :white_check_mark: |
| Older releases, `-canary.N` pre-releases | :x:                |

Only the latest stable release receives security fixes. Canary pre-releases are
test builds without any guarantee; fixes reach them with the next canary.

## Reporting a Vulnerability

Report vulnerabilities via **GitHub Security Advisories**
(repository → Security → Advisories → New draft security advisory).
Do not open public issues for unpatched vulnerabilities.

Include: affected version, impact, and reproduction steps if available.
You will receive an initial response within 7 days.

## Secret Handling

Connection passwords live in the OS keychain (Keychain / Credential Manager /
Secret Service) and are never written to localStorage, logs, or error messages.
SSH tunnel ports are memory-only. When reporting bugs, redact hosts, usernames,
and connection strings.

## Start Picture

When l8db quits, it saves a picture of its start view so that the next start
shows content at once. The picture contains names and sizes only: the
connection with its host, schemas, tables and the titles of open tabs. Rows,
results, SQL texts and error messages are left out. It lies in `startup` inside
the local cache folder (folder mode `0700`, file mode `0600` on macOS and
Linux), is shown once and deleted right after the next start.

## Table Snapshots

Table snapshots contain real rows in plain text. They are stored only on this
computer in `table-snapshots` inside the local app data folder (folder mode
0700, files 0600 on macOS and Linux; the user profile's permissions on Windows).
They are not synced, not included in telemetry, and not readable through the AI
assistant or MCP. Restore SQL opened in the editor is an ordinary query tab and
follows the rules for query tabs.

Snapshots are deleted from the table's "Zeitreise" view (Objekt menu), when their connection is
deleted, or all at once under Settings → Speicher. The temporary copy used to
compare with the current state is removed after use and again at app start.
