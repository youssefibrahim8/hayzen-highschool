# Third-Party Notices

Hayzen is licensed under the MIT License (see `LICENSE`).

## pingdotgg/t3code (MIT License)

Parts of Hayzen are copied or adapted from `pingdotgg/t3code`, licensed under the MIT License:

- The web design system: `apps/web/src/styles/t3code.css` and the UI primitives in
  `apps/web/src/components/ui/`.
- Web shell and assistant chat interaction patterns in `apps/web/src/`: sidebar row styling,
  Side View tab strip and resize handle, composer surface/actions/prompt history/slash menu,
  code block copy header, timeline auto-follow, elapsed timer, focus restoration, and the
  one-time GitHub star prompt.
- The desktop frameless title bar, persistent Electron browser session hardening (reduced
  Chrome User-Agent, `Sec-CH-UA` client hints, permission guardrails), the OS secure-storage
  wrapper, the SQLite worker-thread pattern, outbox/receipt job durability, and the ChatGPT
  dynamic-client OAuth protocol.
- Contributor automation in `.github/`: the release workflow, the PR conflict window and
  closing notice (`.github/scripts/pr-windows.cjs`), issue label sync, the stale
  "needs more info" workflow, the Windows test lane, and the agent triage playbook
  (`.github/triage/PLAYBOOK.md`).

> Copyright (c) 2026 T3 Tools Inc.
>
> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all
> copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.

Hayzen is an independent open-source project and is not affiliated with, endorsed by, or
sponsored by T3 Tools Inc. or T3 Code. The T3 Code name, logos and icons are T3 Tools Inc.
trademarks and are not used by Hayzen; Hayzen's name, logo and icons are its own.

The hayzen.ca landing page (`apps/site`) shows the logos of AI providers Hayzen can connect to
(Anthropic Claude, OpenAI ChatGPT, Google Gemini, Ollama, OpenRouter, Groq). The SVGs come from
[`@lobehub/icons-static-svg`](https://github.com/lobehub/lobe-icons) (MIT). The logos and names are
trademarks of their respective owners, are used only to identify those services, and do not imply
affiliation or endorsement.

## Mozilla PDF.js

The offline PDF extractor redistributes the pinned `pdfjs-dist` build (Apache License 2.0), its CMaps, and its standard fonts. The desktop resource bundle includes the upstream `LICENSE`, `cmaps/LICENSE`, `standard_fonts/LICENSE_FOXIT`, and `standard_fonts/LICENSE_LIBERATION`.
