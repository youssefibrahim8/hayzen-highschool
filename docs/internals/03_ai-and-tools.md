# AI Providers & Tool Architecture

Hayzen is **model-agnostic**: students can switch freely between local CLI subscriptions, ChatGPT OAuth, local Ollama models, or any API provider right inside the chat composer without lock-in.

## Provider Layer (`apps/server/src/ai/`)

| Provider ID     | Mechanism                                                        | Key Required | Notes                                                                                             |
| --------------- | ---------------------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------- |
| `claude_cli`    | Spawns local `claude` CLI (`stream-json`)                        | No           | Uses student's existing Claude Code subscription; strips `CLAUDECODE` and `ELECTRON_RUN_AS_NODE`. |
| `agy_cli`       | Spawns local `agy` CLI (`--output-format text --print <prompt>`) | No           | Uses student's existing Antigravity / Google subscription.                                        |
| `codex_cli`     | Spawns local `codex exec --json`                                 | No           | Uses the existing Codex login. Compatible CLIs use per-turn native MCP and image attachments.     |
| `chatgpt_oauth` | OpenAI dynamic-client OAuth (`PKCE S256` + loopback callback)    | No           | Access/refresh tokens encrypted in `SecretStore`.                                                 |
| `ollama`        | Local OpenAI-compatible HTTP (`127.0.0.1:11434/v1`)              | No           | 100% offline local inference.                                                                     |
| `openai_compat` | OpenAI / OpenRouter / Groq / LM Studio                           | Yes          | Stored encrypted in `SecretStore`.                                                                |
| `anthropic`     | Anthropic API (`@ai-sdk/anthropic`)                              | Yes          | Lazy-imported on first invocation.                                                                |
| `gemini`        | Google AI Studio (`@ai-sdk/google`)                              | Yes          | Lazy-imported on first invocation.                                                                |

## Shared 13-Tool Registry (`apps/server/src/tools/registry.ts`)

Both **Ask Hayzen** (`chat.send`) and the opt-in **local MCP server** (`/mcp`) share one tool catalog (`HAYZEN_TOOLS`). Read-only tools are exposed to MCP; `propose_change` (`readOnly: false`) is available only inside Hayzen chat and creates a pending Inbox `Change` rather than mutating directly.

Key tools:

- **Daily & Search:** `get_today`, `search_semester`, `get_course`, `get_assessment`, `get_source`
- **Timetable & Study Planning:** `get_class_schedule`, `find_study_slots`
- **Exams, Transcript & Degree Progress:** `get_exam_schedule` (includes tight/back-to-back crunch detection), `get_transcript_and_cgpa`, `get_degree_audit`
- **Deterministic Calculators:** `simulate_grade`, `simulate_cgpa`
- **Approval-Gated Edits:** `propose_change`

Compatible Codex CLIs use one ephemeral `codex exec` process for the whole Ask turn rather than starting one per tool call. It connects to a private, authenticated loopback [MCP server](https://developers.openai.com/codex/mcp) with an explicit allowlist of academic reads and pending Inbox proposal tools. It does not expose the generic tool dispatcher, research browser, or study-state edits. The same service handles tool execution, pending changes, and citation verification. Hayzen replays retained text history for follow-up turns, so a new turn does not require opening or reusing a saved Codex session.

Student-attached lasso images use Codex's documented [image input](https://developers.openai.com/codex/cli/reference), not a shell command. Hayzen uses at most two private temporary images per turn and removes them after completion or cancellation. The selected Codex model must accept image input. This does not add browser screenshot support.

Older or shell-wrapped Codex installs, Claude Code, and Antigravity continue to use the existing text-based tool exchange. That path can supply the bounded academic context from `buildSemesterContext()`. Hayzen does not assume that flags or vision support in one CLI work in another.

## Citation Verification

Every assistant message passes through `verifyCitations()` (`packages/core/src/citations.ts`) against the exact set of `SourceId`s returned by tools (or included in context) during that turn. Unknown `[S:...]` references are stripped and recorded as `unverifiedClaims: true`. `validateMaterialCitations()` (`apps/server/src/ai/material-citations.ts`) does the same for `[M:id:pN]` pages and `[A:id]` annotations: an annotation counts only if a tool returned its quote, comment or OCR text that turn, so bare ink, attachment labels and earlier turns are replaced with a "not verified" note.

## Adding a New Tool or Provider

1. **New tool:** Add a `defineTool(...)` entry in [`apps/server/src/tools/registry.ts`](../../apps/server/src/tools/registry.ts), keep all math inside `@hayzen/core`, mark `readOnly: true` unless it creates an Inbox proposal, update `buildSystemPrompt()` in `service.ts`, and add a test in `apps/server/src/server.test.ts`.
2. **New provider:** Add the ID to `AiProviderIdSchema` (`packages/contracts/src/ai.ts`), register metadata & lazy factory in `apps/server/src/ai/providers.ts`, update the Settings blurb in `apps/web/src/routes/settings.tsx`, and verify secrets never leak in `apps/server/src/ai/ai.test.ts`.

## 2026-12-12 · Chat history and tool costs

The chat service began sharing a single history budget across study and ordinary turns. It reconstructed the conversation from the retained thread after edits, including attachment text, selected tool summaries and visible quiz questions. The student could change providers within a thread. Earlier references helped resolve follow-ups. Only evidence supplied on the current turn could authorize a citation or figure.

Chat began requesting a brief course lookup by default. The full course record remained available through `view="full"`. Filtered file lists and page reads became directly available so a notes question could skip the course record and tool catalog. The local CLI semester snapshot was limited to the opening turn outside guided study. Usage totals counted each provider step, so a large early tool result could contribute input tokens multiple times.
