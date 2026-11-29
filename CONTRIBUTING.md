# Contributing to YuLiang (余粮)

Thanks for your interest in contributing to **YuLiang**! Contributions of all kinds are welcome — bug fixes, new AI provider adapters, translations, custom pet packs, and documentation improvements.

## Local Development

### Prerequisites

- **Node.js 22+** and **pnpm**
- **Rust 1.80+** (`rustup` / `cargo`)
- **Linux only**: `libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev libxdo-dev patchelf`

### Run & Test

```bash
pnpm install
pnpm tauri dev          # Start desktop app with hot reload
pnpm test:rust          # Run Rust unit tests (cargo test)
pnpm build              # TypeScript check + production frontend build
```

## Ways to Contribute

### 1. Add a Translation (i18n)

See [`src/i18n/README.md`](src/i18n/README.md) for instructions on:
- Exporting a JSON template from **Settings → Language → Export Template** to test a custom language pack immediately at runtime.
- Submitting a built-in language PR under `src/i18n/locales/<lang>.json`.

### 2. Add or Improve an LLM Provider

Provider definitions live in `src-tauri/src/registry.rs`, quota adapters in `src-tauri/src/providers.rs`, and local scanners in `src-tauri/src/scanners.rs`. Please include unit tests covering parsing and error cases.

### 3. Custom Pet Packs

See [`docs/PET_CUSTOMIZATION.md`](docs/PET_CUSTOMIZATION.md) for the sprite sheet and state pack specification.

## Pull Request Guidelines

- Keep PRs focused and well-scoped.
- Ensure `pnpm test:rust` and `pnpm build` pass cleanly with zero warnings.
- Follow existing UI copy conventions: concise, clear, and free of redundant filler text.
