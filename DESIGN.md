# Hayzen design direction

**Current implementation (October 5, 2026).** Tokens live at the top of `src/style.css`. Paper `#fffdf8` cards on a warm canvas `#f6f2e9` with a faint 26px grid (removed by “Calm paper”), ink `#26221c`, pencil `#756e62`, rules `#e7e0d1`. A lavender highlighter (`#ddd5ff`, ink `#4537b3`) marks the active page, page titles and selected states; solid ink is the primary button. Course colours (moss, plum, denim, ochre, rose) always appear with the course code. Patrick Hand is used only for page and card titles, Caveat only for small margin notes, DM Sans for everything readable. Dates, times and grades use tabular numbers. Urgency uses words plus red/amber, never course colour. Form controls never show browser defaults: selects, dates and times use Hayzen’s own pickers (`src/components/Controls.tsx`, paper menus with the lavender highlight), and checkboxes, sliders, number fields, progress bars and disclosure arrows are restyled in `src/style.css`. The rest of this document records the original direction.

**Palettes (December 6, 2026).** Like t3code, Settings → Appearance offers named palettes (Hayzen, Paper, Grove, Ocean, Ember, Iris, Rosé), each with a light and a dark variant, plus contrast, text size and clock. A palette is three colours per appearance (canvas, ink, accent) in `apps/web/src/styles/themes.css`; every surface is derived from them. "Paper" keeps the original notebook direction above. Course and urgency colours never change with the palette.

**Theme packs (December 7, 2026).** Settings → Appearance → Themes adds louder, opt-in looks on top of the palettes: `.hayzen-theme.json` files from a bundled gallery (CRT Phosphor, Synthwave Sunset, Aero Glass, Pocket LCD, ASCII Field, …) or imported from a file. A pack is data, not CSS: colours per appearance plus whitelisted fonts, radius, border, shadow, effects and bundled backdrops, all implemented in `apps/web/src/styles/theme-packs.css` and `apps/web/src/lib/themeEffects.ts`. The rules that keep them usable:

- Legibility is measured, not hoped for. `@hayzen/core` refuses any pack where ink, muted or accent text, button labels, the focus ring, or the fixed course and urgency chips drop below WCAG AA (chips: 3.9:1, the stock palettes' floor), including over the worst pixel of its backdrop and textures.
- Textures and backdrops sit behind the page, never under cards, and all textures together stay at 8% of the glow colour. Overlays (scanlines, vignette) are faint and never take the pointer.
- Loud fonts (comic, handwritten, typewriter, condensed) only reach page and section titles; body text keeps a readable stack. Heading glows and misregistration are for large text only.
- Motion stops under `prefers-reduced-motion`. Calm mode and More contrast remove every texture, overlay, backdrop and animation and keep the colours, so removing the gimmick always leaves the complete product.
- Course and urgency colours never change with a theme.

**Plan, Study, Ask (December 10, 2026).** The desktop is now three modes, switched from the title bar, and each has its own sidebar. The stock font is Geist, with Geist Mono for codes and numbers.

- **Plan** (`/`) opens on Today. It starts with one sentence saying what's next, then a timeline of today and tomorrow (classes, due work, free gaps). One-line rows in the margin cover changes waiting for approval, what's new since yesterday, what's coming up and tasks. Calendar has Week, Month and Agenda views. The coming weeks' load is described in a sentence, not shown as cards.
- **Study** (`/study`) fills the page with the open lectures and notes, split side by side when the iPad follows. The library sits in the sidebar.
- **Ask** (`/ask`) opens on one heading and up to four one-line asks built from the student's week. It shows no stats, since Today already has them.
- Flashcards are opt-in: they appear in the library only once the student has made some, and never as a page, tab or default Today section.
- The iPad shows a class bar while a class is on. One tap opens the course's newest lecture beside today's notebook. On a phone-sized screen the same companion shows Today, Courses and Ask tabs instead of the writing desk.
- The mark is a folder with a serif H, in black or white only (`apps/web/src/components/HayzenMark.tsx`, `apps/desktop/resources/icon.svg`).
- Later the same day, the stock Hayzen palette took the look the mark implies: monochrome, Zilla Slab on page titles, the wordmark and the Plan/Study/Ask folder tabs, 1.5px rules, chunkier icons, and on dark no white fills except text, the mark and small controls. It is scoped to `html[data-folder]` and Tailwind's `folder:` variant. The original zinc and indigo look stays as the Classic palette.

## Every element earns its place

**Everything on the screen has an actual reason for being there.** A student opens Hayzen to know what to do next. Anything that doesn't help with that, or with checking where something came from, is taken off the screen. Before adding something, or while reviewing a page, it has to pass these tests:

1. **It answers a question the student actually has here.** Decoration, slogans and generic tips that never change don't answer one. Personality comes from typography, paper and the way things are written, not from extra text.
2. **It is said once.** If the same fact, count or action is already on the page, or always visible in the shell (the global **Add** menu, the Inbox badge, the nav), it isn't repeated. A page-level button that does what the top bar does gets removed.
3. **It doesn't repeat what's already understood.** No course tag on rows inside that course's page, no "from Brightspace" on every row when the section heading already says it, no university name when every course is at the same university, no "Lecture" on every lecture.
4. **It shows the student's real thing, not the source system's raw label.** Titles are cleaned (`Assignment 3:Gate-level…_F26` → `Assignment 3: Gate-level…`). The same piece of work from two places (a Brightspace drop box and its quiz) is shown once. Tests are tests, even when Brightspace stores them as quizzes. Automated notices (receipts, auto-replies, "due in 2 days" emails) never compete with real messages.
5. **It's organized the way a student thinks.** Group by what it is and when it matters (upcoming, no date yet, done; outline, lectures, labs, exercises), not by import order or file date.
6. **An empty state earns its place by saying what will appear and how to get it.** A card with nothing in it and nothing to do is hidden.
7. **A number is shown only when it means something.** A count that can't be acted on, a grade calculated from weights Hayzen can't trust, or a date that's really a file's upload date, is left out or explained.
8. **An action is offered only when it can work.** A file Hayzen already knows it can't read doesn't get a "Read into Hayzen" button.

Data-shaping rules (titles, kinds, duplicates, message triage, material groups) live in deterministic code in `shared/organize.ts` and `shared/clean.ts`, so every page, the AI context and MCP see the same organized semester.

Status: proposed planning direction. Based on the user's explicit request for a sketchbook, scrapbook, aesthetic thrifty indie feel. Visual mockups have not been generated in this planning pass.

## The scene

A student opens Hayzen on a laptop at a sunlit library desk, beside a secondhand notebook with taped-in scraps, wanting to settle their nerves and decide what to work on next.

Use a light paper canvas. The personality comes from collected materials and personal marks. Academic content remains clear, dependable, and easy to scan.

## Physical anchors

- A thrifted clothbound sketchbook: soft cover color, imperfect edges, personal ownership.
- A campus photocopied zine: economical ink, expressive headlines, cut-and-paste details.
- An annotated course handout: highlighted dates, pencil notes, folded corners, useful margins.

These are creative references, not external assets to copy. Avoid luxury editorial styling, sterile cream minimalism, neon tech styling, and a mass of floating sticky notes.

## Composition

The interface feels like an open notebook with a quiet rail of labeled dividers. One large working page owns the screen. A narrow margin carries next-class context or a short annotation. Use ruled lists, document excerpts, and timelines rather than wrapping everything in cards.

Aim for approximately 85% calm functional layout and 15% scrapbook character. Use at most one dominant collage moment per screen. Tape attaches a significant note or imported document; it does not decorate every button. Never overlap critical information.

Allow decorative scraps to rotate by roughly 1–2 degrees. Keep headings, forms, navigation, calendar events, source labels, and grade data level. Torn edges belong at section boundaries, outside reading areas. No busy texture behind small text.

## Palette

Strategy: restrained warm neutrals with brick actions; a separate limited palette identifies courses. These are proposed OKLCH starting values, not contrast-certified implementation tokens.

| Role       | Starting value          | Use                                  |
| ---------- | ----------------------- | ------------------------------------ |
| Paper      | `oklch(0.96 0.018 85)`  | Main reading surface                 |
| Oat cover  | `oklch(0.90 0.027 78)`  | App canvas and notebook rail         |
| Graphite   | `oklch(0.28 0.018 60)`  | Main text and outlines               |
| Pencil     | `oklch(0.45 0.018 65)`  | Secondary text                       |
| Brick ink  | `oklch(0.47 0.13 30)`   | Primary action and active selection  |
| Faded moss | `oklch(0.54 0.07 135)`  | Course identity                      |
| Denim ink  | `oklch(0.53 0.08 250)`  | Course identity                      |
| Dusty plum | `oklch(0.53 0.075 325)` | Course identity                      |
| Ochre      | `oklch(0.64 0.10 80)`   | Course identity and small highlights |

Give each course a persistent color plus visible course code. Use pale fills with dark labels after checking contrast. Urgency also needs words and an icon; course color must never imply warning severity. Focus rings must remain visible against every surface.

## Type and material

Prototype headings can use Georgia for a familiar printed-page feel; interface text can use Segoe UI/system sans. Use handwriting sparingly for short marginal phrases, never for dates, grades, navigation, or paragraphs. Final lettering and font choices can be refined in the concept pass without purchasing fonts.

Start body text at 16px, small metadata at 13–14px, section headings at 22–26px, and page titles at 36–44px on desktop. Keep prose near 65 characters per line. Use tabular numbers for times and grade calculations.

Use fine graphite rules, subtly uneven decorative strokes, one soft paper shadow where physical layering matters, and very faint paper grain. No gradients, glass panels, sticker shadows on every element, or looping decoration. Texture assets should be small, locally available, and nonessential.

## Components

| Element         | Character                     | Functional requirement                            |
| --------------- | ----------------------------- | ------------------------------------------------- |
| Navigation      | Notebook index tabs           | Text labels, stable order, obvious selection      |
| Primary action  | Solid brick ink, simple shape | Consistent button behavior and focus              |
| Course marker   | Small printed label           | Course code always accompanies color              |
| Deadline row    | Annotated agenda entry        | Due time, weight if known, source, state          |
| Change notice   | One clipped correction slip   | Old → new value, reason, source, review action    |
| Source detail   | Attached document excerpt     | Exact quote, location, timestamp, original link   |
| Task            | Plain checklist               | Completion is a real saved state                  |
| Grade simulator | Ruled calculation page        | Slider and numeric input, explicit assumptions    |
| Search          | Quiet “Ask Hayzen” field      | Results before long AI prose, keyboard accessible |

Each interactive element needs default, hover, focus, active, disabled, loading, and error behavior. Decoration cannot be mistaken for a control. Avoid deeply nested panels; open detailed evidence in an adjacent area on desktop or a dedicated page on mobile.

## Motion

Most feedback should take 150–220ms using opacity and transform. When a deadline changes, briefly connect the before/after values and leave a readable history. The onboarding reveal may assemble the confirmed semester in a short sequence, with a skip option. Never hold usable data behind animation. Reduced motion shows the final state immediately.

## Responsive behavior

On wide screens, use an approximately 200px navigation rail and a generous main page, with an optional 260px context margin when space allows. Collapse the margin before compressing readable content. At narrow widths, use one column and labeled bottom navigation for Today, Calendar, Courses, and More; keep Ask accessible near the page title.

Calendar defaults to an agenda on a phone, with explicit access to week view. Grade tables have a structured compact alternative. Every drag interaction also has a button or form alternative. Verify zoom, long course names, large text, and keyboard order.

## Visual acceptance

- Today shows the next class, nearest relevant deadline, and meaningful change without searching.
- A screenshot feels recognizably personal and indie while dates and numbers remain crisp.
- Removing tape, grain, and doodles leaves a complete, usable product.
- Course colors and state labels match across every view.
- Calm mode removes decorative textures and rotations without changing functionality.
- Contrast, keyboard use, touch targets, zoom, and reduced motion are checked in implementation.
