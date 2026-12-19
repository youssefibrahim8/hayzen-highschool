# Using Hayzen

Hayzen is a 100% free, open-source, local-first AI desktop workspace for university students. All of your courses, grades, course materials, flashcards, timetable, exam schedule, transcript, and chats stay on your own computer.

## Install & Update

Download Hayzen from [hayzen.ca](https://hayzen.ca) or the [latest GitHub release](https://github.com/omaribrahim6/hayzen/releases/latest):

- **Windows:** run `Hayzen-<version>-win-x64.exe`. It installs for your account only (no admin prompt) and adds Hayzen to the Start menu. If SmartScreen warns about an unrecognized app, choose **More info → Run anyway**.
- **macOS:** open the `.dmg` for your Mac (**Apple silicon** or **Intel**) and drag Hayzen into Applications. If macOS says it can't verify the developer, right-click Hayzen → **Open** the first time.
- **Linux:** install the `.deb` with `sudo apt install ./<file>.deb`, or make the `.AppImage` executable (`chmod +x`) and run it. Both update themselves.

Hayzen checks for updates in the background. When one is out, an **Update available** pill appears at the bottom of the sidebar: click it to download, then **Restart to update**. Nothing downloads or installs without your click, and your data stays where it is. **Settings → Updates** shows your version, lets you check by hand, and switches between **Stable** releases and **Nightly** builds of the newest changes.

## 1. Connect Your School (1-Click Sign in & Sync)

On first launch, choose your university and sign in on its own page, or select **Skip setup** to go straight to Today. A new installation opens with a separate demo semester. **Connect an AI provider** is optional and separate from your university login.

Select **Take the tour** for five short pointers inside the workspace. Move with **Next** and **Back**, or leave at any point with **Skip tour** or **Esc**. Under **Settings → University**, use **Open setup** to review your connections or **Take the tour** to replay the guide. Neither action signs you in or changes your semester on its own.

To connect later, or to sign in again:

1. Open **Settings → University** (or click the **University** status pill at the bottom of the sidebar) and choose your school.
2. Click **Sign in & sync** to open your university's official login page (including Duo / MFA) and immediately run a sync once authenticated. Hayzen never sees or stores your university password. The sign-in window's title bar starts with the address of the site you are on, so you can check it is your university's login site before typing your password.
3. On single-SSO schools like **Carleton University**, that one login automatically syncs:
   - **Brightspace** — active courses, assignments, quizzes, live gradebook, announcements, course content files, and syllabus excerpts
   - **Carleton Central** — weekly class timetable (buildings, rooms, instructors, CRNs), official exam schedule (including seat rows), official final grades & CGPA, academic standing, and holds
   - **myAudit** — degree audit progress and remaining graduation requirements

   At the **University of Ottawa**, the same single Microsoft sign-in syncs Brightspace plus:
   - **uoCampus** — weekly class timetable (rooms, instructors, class numbers), official midterm and final exam schedule (every room for split exams), official final grades & CGPA from your course history, and holds
   - **My Academic Requirements** (uoCampus) — degree requirements, units still needed, and the courses that would satisfy them

**How Hayzen keeps your course list honest and clean:**

- **Honest session checks:** Hayzen checks whether a live session cookie exists in its isolated browser partition without spawning hidden windows or exposing cookies. If your university SSO expires, Hayzen marks the connection as needing sign-in rather than faking a successful sync.
- **Background refresh (optional).** In **Settings → University**, turn on **Refresh Brightspace courses in the background** after your first sync. While the desktop app is open, Hayzen re-syncs your courses about every 30 minutes with your current sign-in, outside your notification quiet hours. It never asks you to sign in: when your session expires, the connection shows **Sign in again** and refresh waits until you do. SIS and degree audit still sync manually. Deadline changes still go to your Inbox for approval.
- **Automatic Lab / Tutorial merging:** Companion Brightspace shells (such as separate Lab or Tutorial sections) are automatically merged into their parent course so deadlines, files, and grades stay in one place.

### High school students

Hayzen works for high school too:

- **Ontario school boards (the VLE):** pick your board under **Ontario high schools (VLE)** — e.g. _Ottawa-Carleton District School Board_ — and click **Sign in**. Your board's VLE is Brightspace, so you sign in on your board's own page and Hayzen syncs your courses, assignments, quizzes, grades and announcements. Marks show as Ontario achievement levels (Level 4+ … Level 1-, R below 50%).
- **Google Classroom:** in **Settings → School**, click **Connect** on the Google Classroom row. Google opens in your normal browser; sign in with your school Google account and allow access. Hayzen reads your classes, your own classwork and returned grades, and class announcements. It can't see classmates.
  - **"Access blocked" or "needs admin approval"?** Many schools don't let students under 18 use apps until an admin approves them. Ask your school's IT team to allow Hayzen, or add your work by hand in the meantime.
- **School not listed?** Pick **Other high school (Google Classroom)** to use Classroom on its own.
- **Your board signs in with Google** (Halton, Huron-Superior Catholic, Superior North Catholic, Upper Grand, Windsor-Essex Catholic)? Google sometimes refuses to sign in inside apps. If the sign-in window says "This browser or app may not be secure", use Google Classroom instead.

High schools don't show CGPA, the SIS timetable or the degree audit, since those are university systems.

Don't see your university yet? Anyone can add a school in under 40 lines — see [CONTRIBUTING-UNIVERSITIES.md](../../CONTRIBUTING-UNIVERSITIES.md) or file a [University integration request](../../.github/ISSUE_TEMPLATE/university_request.yml).

### Preview a Banner 9 or Degree Works export

Open **Settings → Data → Preview campus exports**. The preview reads only what you choose, never saves, syncs or uploads it, and forgets it when you close the panel.

- **Banner 9:** If your school offers the email export under **View Registration Information**, choose its `.ics` attachment. Recurring classes are listed once, not expanded.
- **Degree Works:** In **Student View**, choose **Print** and paste the **Credits required** and **Credits applied** lines from one block, plus **Catalog year** if shown. Applied credits can include classes in progress; this is not a graduation check.

### Browse an earlier semester

After a sync identifies a later semester, open **Courses → Viewing term** and select the earlier term. Expand a course to see its grades, saved outline, materials, annotations and flashcards. The archive is read-only: returning to Today, checking notifications or syncing still uses the current semester. Chat history and unfiled personal notebooks stay on your desk. You can also ask “How did I do in COMP 1001 in Fall 2026?”; include the term when asking about a retake.

A transcript update or an empty enrollment list alone does not trigger rollover. If the previous and incoming terms cannot be distinguished reliably, Hayzen will not automatically move your data. Archives begin with semesters stored when you upgrade; a previously deleted semester cannot be recovered by this feature.

## 2. Study with Side View, Drag-and-Drop Materials & FSRS Flashcards

Hayzen pairs your AI workspace with a resizable **Side View** (`Ctrl+J` / `⌘+J`) so you can read slides, inspect cited evidence, and review flashcards alongside chat:

- **Supported course materials:** Import local **PDF, PPTX, DOCX, and Markdown** files—or open materials synced from Brightspace. Every document is indexed locally with **BM25 full-text search** so both you and your AI can find exact pages in milliseconds.
- **Universal drag-and-drop:** Drag any supported file from your computer (or a course's files list) onto the Hayzen window or chat composer to import it, open it in the Side View, and attach it directly as an AI context chip.
- **Semantic highlights & FSRS flashcards:** Highlight key passages while reading in the Side View, turn concepts into **FSRS spaced-repetition flashcards**, and review due cards directly in the Side View without leaving your workspace.
- **Page-linked citations:** Click `[S:...]` or `[M:...:pN]` pills in any AI reply to jump straight to the exact source or document page in the Side View.

### Reorder notebook pages or save a copy

Open a handwritten notebook and expand **Notebook pages** on the desktop or iPad. You can insert a page before the current one, move it up or down, or remove it. **Recently removed** restores a page and its ink without affecting the other pages. Page-linked flashcards are hidden while a page is removed and return when you restore it.

Use **Save notebook PDF** for the visible pages, with vector handwriting and PDF notes. It stays on your device. This feature does not modify or export annotations onto imported PDFs. If ink from an older offline session cannot safely be matched to a page after a reorder, the iPad keeps it off the page and offers **Save recovery copy** rather than placing it on the wrong page.

## 3. Pair an iPad over Local Wi-Fi (Zero App Store Needed)

Use your iPad as a fullscreen **Apple Pencil** companion synced live over your local Wi-Fi—no App Store, Mac, or Apple Developer account required.

For security, Hayzen stays loopback-only (`127.0.0.1`) until you turn on iPad pairing. To connect your iPad:

1. Make sure your computer and iPad are on the same local Wi-Fi (or Tailscale) network. The default Hayzen link is unencrypted HTTP, so use a trusted private network or an encrypted overlay, not public Wi-Fi. Advanced setups can [configure verified HTTPS](../operations/02_companion-tls.md).
2. On your computer, open **Settings → iPad & Tablets** and click **Show QR code** (this automatically enables local Wi-Fi access for paired tablets; if your OS firewall prompts, allow Hayzen on private networks).
3. Point your iPad's **Camera** app at the QR code and tap the **Safari** banner — it pairs automatically with a 5-minute single-use code.
4. Safari then asks you to tap **Share → Add to Home Screen**. Open Hayzen from your Home Screen: it runs full screen and is already paired (the Home Screen app takes over the pairing from Safari).
5. Write on lecture PDFs with **Apple Pencil**. A finger scrolls and pinches to zoom; tap the hand button to write with a finger instead.
6. Take notes in **notebooks**: open the library, pick your class and tap **+** for a new notebook (lined, grid, dotted or blank paper). Add pages at the end of a notebook, and group notebooks into folders per class.
7. Tap the **side by side** button to put the lecture on the left and your notes on the right. Drag the bar between them to resize.
8. Turn on **Follow** in the desktop Side View to keep it on the same page and spot as the iPad; with two sides open, pick **Left**, **Right** or **Both**. The other way round, tap the computer button on the iPad to open whatever the desktop has open.
9. Pick the **lasso**, circle part of a slide or your own handwriting, and ask about it. The answer appears on the iPad and the conversation is saved in Ask Hayzen on your computer. On the desktop, **Ask about an area** does the same from the viewer.

Paired devices only receive scoped study access (materials, notebooks, annotations, flashcards, and asking Hayzen about what you circled — never AI keys, university cookies, MCP, other chat threads, or grade edits). Questions asked from the iPad use the AI provider set up on your computer. You can toggle local Wi-Fi access off or revoke any paired device anytime in **Settings → iPad & Tablets**.

### Keep a notebook offline on the iPad

While connected, open a handwritten notebook, choose **Offline notebook**, read what will be stored, then choose **Pin current notebook**. This saves one notebook’s title, paper, handwriting and highlight shapes to this browser profile. It does not copy PDFs, grades, courses, chats, comments, or pairing secrets. Treat the local notebook like any other notes stored on a shared device.

In **Offline notebook**, add pen strokes to a draft. Existing ink and page order are read-only. When you reconnect, choose **Apply drafted strokes**. If the notebook changed or disappeared, the draft stays on the device instead of being moved to another page. Use **Save draft copy** to keep a local recovery file; it is not automatically re-imported.

On ordinary LAN HTTP, keep the companion tab open; browsers do not permit service workers there. Where the browser permits a same-origin service worker, the opt-in feature can keep a public companion shell for reopening offline. To clear the pinned notebook and draft, use **Forget offline copy**. **Forget this device** also clears the pairing on this browser. A desktop reset or remote unpair is recognized when this device next connects.

## 4. Choose an AI Provider

Open **Settings → AI providers** and pick whichever option you prefer—you can also switch models right inside the chat composer:

- **Local subscriptions (no API key):** Use your existing **Claude Code (`claude`)**, **Antigravity / Gemini (`agy`)**, or **Codex (`codex`)** CLI login on your laptop.
- **Sign in with ChatGPT:** Connect your plan without an API key. Requests use the plan’s eligible allowance, which can be shared with Codex, and may use credits if you allow them. Set an app limit in [ChatGPT → Settings → Usage](https://chatgpt.com/settings/usage).
- **Ollama (100% offline & free):** Run local models on your own machine (`http://127.0.0.1:11434`).
- **API keys:** Bring your own Anthropic, Google Gemini, OpenAI, OpenRouter, or Groq key (stored encrypted in your OS keychain/DPAPI).

**Want to preserve Codex usage?** Choose Google Gemini with an [AI Studio API key](https://aistudio.google.com/app/apikey), then select Gemini in Ask. An eligible [Gemini API free tier](https://ai.google.dev/gemini-api/docs/pricing) has separate limits and data-use terms. Don’t send personal, confidential or sensitive information on the unpaid tier. It is not the same as a Gemini or NotebookLM consumer subscription. For sensitive material, consider Ollama on your own computer; local model quality and speed depend on your hardware.

## 5. What You Can Ask Hayzen

- _"What's my exam schedule and where are my seat rows? Build a study plan around my classes."_
- _"What do I need on the COMP 3005 final to finish with an A?"_
- _"If I get two A's and two B+'s this term, what happens to my CGPA?"_
- _"Check my degree audit — what requirements and electives do I still need?"_
- _"Quiz me from the Lecture 7 PDF I just dropped in and create FSRS flashcards for the topics I miss."_
- _"Summarize the latest Brightspace announcements and propose any deadline updates to my Inbox."_

Every grade and CGPA number is calculated deterministically by code, every citation `[S:...]` links straight to the archived source, and every proposed edit lands in your **Inbox** for one-click Approve, Dismiss, or Undo.

### Draft future semesters

**Degree & Transcript → Graduation planner** lets you draft courses over future terms. For each course, enter the prerequisite rule from your academic calendar, or leave it unknown. Hayzen checks your earned transcript credits, then courses drafted in earlier terms (assuming you pass them). A course in the same term does not count, and an unknown rule is never treated as met. The preview ignores restrictions, waivers, seats and future GPA, never changes your enrollment, and resets when you leave the page.

## 6. Make It Yours

- **Themes.** Settings → Appearance has seven palettes (Hayzen, Paper, Grove, Ocean, Ember, Iris, Rosé), each in light and dark. Pick Light, Dark or System, then More contrast, a text size, and a 12- or 24-hour clock. The command palette (Ctrl/⌘+K) switches them too.
- **Theme gallery.** Below the palettes, Settings → Appearance → Themes has bigger looks: CRT Phosphor, Synthwave Sunset, Aero Glass, Pocket LCD, Ruled Notebook, Neo-Brutalist, ASCII Field and more. They ship with the app, so the gallery works offline. **Install** switches to a theme, **Remove** uninstalls it, and clicking any palette goes back to the stock look. **Import theme file…** (or dropping a `.hayzen-theme.json` file anywhere on the window) installs a theme someone shared; **Export** saves the one in use. Calm mode or More contrast turns a theme's textures and animations off and keeps its colours. To make your own, see [Make your own theme](themes.md); every theme is also downloadable from [hayzen.ca](https://hayzen.ca/#themes).
- **Notifications.** Settings → Notifications turns on native desktop notifications while Hayzen is open — covering upcoming deadlines (configurable lead times), exams (evening before and an hour ahead), classes, new grades and instructor feedback after a sync, plus an optional morning summary and quiet hours. Lock-screen safe by default: alerts show course code and title only (scores require opt-in, and feedback text is never included). Clicking an alert opens the relevant page in Hayzen; demo data never notifies.
- **Your calendar app.** Schedule & Exams → **Add to calendar** (or the command palette) exports an RFC 5545 `.ics` file with your weekly classes (including timezone/DST rules), upcoming exams and open deadlines. Import it into Google Calendar (Settings → Import & export), Apple Calendar or Outlook. Stable UIDs and revision numbers mean importing a newer file updates the same events instead of duplicating them.
- **Hand-ins, availability windows & announcements.** For Brightspace assignments and quizzes, Hayzen reads whether you handed them in (and when) on every sync, so there is nothing to tick off. When a quiz or dropbox opens later, stays open for late submissions past its due date, or is closed, Today and the course page show that window right under the title. The ↗ button next to a deadline opens its Brightspace submit page. Course pages also show instructor feedback under each grade, recent course announcements (with the last 7 days surfaced on Today), and how many feedback items, discussion posts, and unattempted quizzes you have left.
- **Editing.** Click a task on Today to edit or delete it. On a course page, use the ⋯ next to an assessment to edit it, mark it excused, mark work Brightspace doesn't track as submitted, or delete one you added. Your notes, excusals and course renames survive every sync. The pencil next to the course title changes its name, colour and instructor. Most of these show an **Undo** for a few seconds.
- **Keyboard.** Ctrl/⌘+1–6 jumps between pages, Ctrl/⌘+N starts a chat, Ctrl/⌘+, opens Settings, and Ctrl/⌘+/ lists every shortcut.

## 7. Privacy, Export & Wipe

- Everything is stored locally on your computer (`hayzen-data/`).
- Demo mode runs in a separate `demo.db` file and never touches your real semester.
- Open **Settings → Your data** at any time to **Export JSON** or **Wipe all data**.

### Keep an encrypted copy of academic records

The [academic snapshot CLI](academic-backups.md) encrypts a Hayzen JSON export and can check what is inside without modifying a workspace. This is not a full backup or a restore command.

## Something not working?

See [Troubleshooting](./troubleshooting.md), which also shows how your coding agent can investigate and draft a bug report for you.
