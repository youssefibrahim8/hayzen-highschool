# Hayzen Documentation

## For Students (`docs/user/`)

- [Getting Started & User Guide](user/README.md) — Installing Hayzen, connecting your university in one SSO login, setting up AI with zero API keys, and privacy/data controls.
- [Conditional grading](user/conditional-grade-plans.md) — What-if bounds, alternative weights, pass hurdles, bonus caps, and grace days.
- [Troubleshooting](user/troubleshooting.md) — Sign-in and sync problems, missing AI providers, iPad pairing, and letting your coding agent investigate and draft a bug report.
- [Make Your Own Theme](user/themes.md) — The `.hayzen-theme.json` format, what each field may hold, how readability is checked, and how to submit a theme to the gallery.

## For Contributors & Maintainers (`docs/internals/`)

- [00 · Glossary](internals/00_glossary.md) — Shared domain vocabulary across contracts, core, server, desktop, and web.
- [01 · Architecture](internals/01_architecture.md) — Local-first SQLite worker, single RPC catalog, lazy AI loading, verified citations, and transactional Inbox receipts.
- [02 · University Connectors & Single-SSO](internals/02_university-connectors.md) — How single-SSO sync works across Brightspace, Ellucian Banner SSB, and uAchieve, Banner traps, high schools (Ontario VLE boards, Google Classroom), and how to add your school or a new platform driver.
- [03 · AI Providers & Tools](internals/03_ai-and-tools.md) — Model-agnostic provider layer (local CLI subscriptions, ChatGPT OAuth, Ollama, API keys), shared AI/MCP tool registry, and citation verification.
- [04 · Testing & Performance](internals/04_testing-and-performance.md) — Test strategy, anonymized parser fixtures, and RAM/startup profiling.
- [05 · Materials, Annotations, Side View & iPad](internals/05_materials-annotations-ipad.md) — Brightspace/local course materials, T3 Code-style multi-tab Side View, universal drag-and-drop, live iPad PencilKit sync, and deferred AI tool engine.

## Operations & Maintenance (`docs/operations/`)

- [00 · Development Runbook](operations/00_development.md) — Prerequisites, local dev commands, Windows `ELECTRON_RUN_AS_NODE` gotcha, and data directory locations.
- [01 · Release & Maintenance](operations/01_release.md) — Cutting Stable and Nightly releases, installers and auto-updates, signing secrets, pre-release checklist, security triage.
- [02 · Verified HTTPS for iPad pairing](operations/02_companion-tls.md) — Advanced private-network certificate, DNS name, and interface setup.
- [02 · Google Classroom OAuth setup](operations/02_google-classroom.md) — Creating the Google OAuth client, scopes, verification, and the school-admin blocks students hit.
- [03 · Upstream Sync](operations/03_upstream-sync.md) — How new Hayzen releases flow into Hayzen Highschool: the daily sync PR, the token it needs, and merging conflicts by hand.

## Governance

- [CONTRIBUTING.md](../CONTRIBUTING.md) · [CONTRIBUTING-UNIVERSITIES.md](../CONTRIBUTING-UNIVERSITIES.md) · [SECURITY.md](../SECURITY.md) · [CODE_OF_CONDUCT.md](../CODE_OF_CONDUCT.md) · [TRADEMARK.md](../TRADEMARK.md) · [THIRD-PARTY-NOTICES.md](../THIRD-PARTY-NOTICES.md)
