# LitePost

Lightweight desktop API request tool built with **Rust + Tauri v2 + TypeScript**.

## Features

- **HTTP Client (`reqwest` + `rustls-tls`)**: `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS`, custom timeout, per-project Cookie Jar, and per-project `Ignore SSL` toggle.
- **Multi-Tab & Session Restore**: Open multiple requests in parallel, double-click tab to rename, dirty indicator (`•`), unsaved changes prompt (`Save`, `Discard`, `Keep & Exit`, `Save All`, `Discard All`), and automatic session restore.
- **Projects, Folders & Environments**:
  - Organize saved requests into folders with drag-and-drop and right-click context menu (`Duplicate`, `Rename`, `Move to Folder`, `Delete`).
  - Command Palette (`Ctrl+K`) for instant search across saved endpoints.
  - Environment variables (`{{var}}`) with syntax highlighting, hover tooltip, `Ctrl+Click` jump-to-definition, autocomplete (`{{`), secret masking (`🔒`), and dynamic variables (`{{$uuid}}`, `{{$timestamp}}`, `{{$isoTimestamp}}`, `{{$randomInt}}`, `{{$randomEmail}}`).
- **Body & Auth**:
  - Body modes: `None`, `JSON` (syntax highlighted + `Format JSON`), `Raw`, `x-www-form-urlencoded`, and `form-data` (`multipart/form-data` file upload).
  - Auth modes: `No Auth`, `Bearer Token`, `Basic Auth` (with `{{var}}` highlight & autocomplete).
- **Response Viewer & Post-Response Extract**:
  - Collapsible JSON Tree View (`Expand All` / `Collapse All`), `Find` (`Ctrl+F`), `Pin` & `Diff` comparison, `Save` response to file, and `Copy`.
  - Quick Extract (`+ Env` / `Path`) directly from JSON Tree nodes, plus automatic post-response JSON Path extraction rules (`Extract` tab).
- **Import & Export**:
  - Import **cURL** (Windows CMD `^` and Bash `\`), paste URLs or cURL directly into the URL bar with automatic `{{var}}` replacement.
  - Import **Swagger / OpenAPI** JSON from URL or file.
  - Export **cURL / fetch / PowerShell** snippets (with secret masking) and single-file `.litepost.json` Project bundles.
- **Flexible Layout**: Toggle between vertical and horizontal split (`⬓` / `⬒`).

## Development

```bash
npm install
npm run tauri dev
```

## Release Build

```bash
npm run tauri build -- --no-bundle
```
