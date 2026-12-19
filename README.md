<p align="center">
  <a href="https://hayzen.ca">
    <img src="./apps/desktop/resources/icon.png" width="80" height="80" alt="Hayzen logo" />
  </a>
</p>

<h1 align="center">Hayzen Highschool</h1>

<p align="center">The open-source workspace for your whole semester. University and high school.</p>

<p align="center">
  <a href="https://github.com/omaribrahim6/hayzen/releases/latest"><strong>Download</strong></a> ·
  <a href="https://hayzen.ca">Website</a> ·
  <a href="./docs/user/README.md">User guide</a> ·
  <a href="./docs/README.md">Docs</a> ·
  <a href="./CONTRIBUTING-UNIVERSITIES.md">Add your university</a>
</p>

<p align="center">
  <img src="./.github/readme/hero.png" width="100%" alt="Hayzen on desktop answering whether you're on track for an A- in a course, with the folder mascot thinking about a follow-up" />
</p>

> An extension of [Hayzen](https://github.com/omaribrahim6/hayzen) that brings it to **high school students**. Hayzen itself is built for university students; this project adds:
>
> - **All 53 Ontario school boards on the provincial VLE** (Brightspace at `<board>.elearningontario.ca`), each address and sign-in provider checked live, with Ontario achievement levels (Level 4+ … R).
> - **A Google Classroom connector** using Google's official API: sign-in in the student's own browser (PKCE + loopback OAuth), read-only scopes, never reads classmates. It handles UTC due dates, stale classes, and points-based or weighted-category grades.
> - **A high-school mode** across the app: "school" wording, a grouped school picker, university-only screens hidden, and an age-appropriate AI assistant.
> - **Tests** (+53), including checks against Google's published Classroom API definition and a live Electron probe of every board's sign-in page.
>
> Design notes: [connector internals](./docs/internals/02_university-connectors.md#high-schools) · [Google Classroom setup](./docs/operations/02_google-classroom.md). Everything below is Hayzen's original README, updated for high school support. Hayzen Highschool tracks upstream Hayzen, so its new features land here too.

Hayzen brings your courses, grades, timetable, exams, course files and degree audit onto your own laptop, then lets any AI model you already use answer questions about them. Sign in once through your university's own login. Nothing leaves your computer unless you send it to a model.

On an iPad it becomes a notebook: the class you're in opens its lecture beside today's notes, and you write on both with Apple Pencil.

<p align="center">
  <img src="./.github/readme/ipad.png" width="100%" alt="Hayzen on an iPad during class, with the STAT 2507 lecture beside a handwritten notebook page, and on a phone showing tomorrow's classes" />
</p>

## What you get

- **One sign-in.** At single-SSO schools like Carleton, signing in once syncs Brightspace (courses, grades, content), Carleton Central (timetable, exams, CGPA) and myAudit (degree audit). At uOttawa the same Microsoft sign-in syncs Brightspace and uoCampus (timetable, midterms and finals, CGPA, holds, academic requirements). Hayzen stores no passwords.
- **High school too.** All 53 Ontario school boards on the provincial VLE (Brightspace) are built in, with Ontario achievement levels. **Google Classroom** connects through Google's official API in your own browser (read-only, never classmates), on its own or next to your board's VLE. See [the user guide](./docs/user/README.md#high-school-students).
- **Plan, Study, Ask.** Plan shows today, the week and what's due. Study puts your PDFs, slides and notes on a desk. Ask answers from your own data, with sources.
- **Your AI, your choice.** Use Claude Code, Antigravity, Codex, Sign in with ChatGPT, Ollama (fully offline), or an API key for Anthropic, Gemini, OpenAI, OpenRouter or Groq.
- **Code computes, AI explains.** Grades, drop-lowest rules, exam hurdles, CGPA and free study time are calculated in code. Anything the AI wants to change waits in your Inbox for Approve, Dismiss or Undo.
- **iPad without the App Store.** Pair over Wi-Fi with a QR code, add it to your Home Screen, and write on lectures and notebooks. Ink syncs back to your computer.
- **Light on your laptop.** Built-in SQLite on a worker thread, no bundled browser, and AI SDKs load only when you use them.
- **Open.** MIT licensed. Adding a university takes a small manifest on top of reusable Brightspace, Banner and uAchieve drivers.

## Install

Download the installer for Windows, macOS or Linux from the [latest release](https://github.com/omaribrahim6/hayzen/releases/latest). Hayzen updates itself from GitHub Releases; an **Update available** pill appears at the bottom of the sidebar when a new version is out.

Then:

1. **Connect your university.** Open **Settings → University**, pick your school and click **Sign in & sync**.
2. **Ask something.** Connect an AI provider in **Settings → AI providers**, then try "What's due this week?"
3. **Pair an iPad (optional).** Open **Settings → iPad & Tablets**, click **Show QR code**, scan it with the iPad's Camera, and tap **Share → Add to Home Screen** in Safari. The default link isn't encrypted, so pair on a network you trust. Advanced setups can [configure verified HTTPS](docs/operations/02_companion-tls.md).

The [User guide](./docs/user/README.md) walks through each step.

## Build from source

```bash
pnpm install
pnpm build
pnpm --filter @hayzen/desktop start
```

For hot-reload development (Vite + Electron), see the [Development runbook](./docs/operations/00_development.md).

## Documentation

- **Students:** [User guide](./docs/user/README.md)
- **Contributors:** [Docs index](./docs/README.md) · [Architecture](./docs/internals/01_architecture.md) · [University connectors](./docs/internals/02_university-connectors.md) · [AI and tools](./docs/internals/03_ai-and-tools.md)
- **Adding your university:** [CONTRIBUTING-UNIVERSITIES.md](./CONTRIBUTING-UNIVERSITIES.md)
- **Project:** [CONTRIBUTING.md](./CONTRIBUTING.md) · [SECURITY.md](./SECURITY.md) · [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md)

## License

MIT for the code. See [LICENSE](./LICENSE) and [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md). The Hayzen name, logo and mascot are not covered by the license: see [TRADEMARK.md](./TRADEMARK.md).
