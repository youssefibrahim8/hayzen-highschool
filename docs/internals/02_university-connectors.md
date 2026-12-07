# University Connectors & Single-SSO Sync

Hayzen separates **reusable platform drivers** from **university manifests** so adding a new school rarely requires writing custom scraping code.

## Why Single-SSO Works Without IT Admin Registration

Most universities authenticate their LMS (Brightspace / Canvas), Student Information System (Banner / PeopleSoft), and Degree Audit (uAchieve / DegreeWorks) behind one shared Identity Provider (ADFS, Microsoft Entra, Shibboleth, or CAS).

Hayzen gives each university one isolated persistent Electron session partition (`persist:hayzen-brightspace-<universityId>`) in [`apps/desktop/src/browser-session.ts`](../../apps/desktop/src/browser-session.ts):
1. The student signs in **once** through their university's real login & MFA page inside an on-demand Electron `BrowserWindow` (destroyed immediately on close). Hayzen never sees or stores their university password.
2. During background sync (`university.syncAll`), Hayzen opens a **single hidden `BrowserWindow`** in that same partition, performs same-origin `fetch(..., { credentials: "include" })` calls so `SameSite=Lax/Strict` session cookies are always sent honestly, and destroys the hidden window in `endSync()` (`0 MB` idle RAM).

## Platform Drivers & Hard-Won Implementation Traps

### Brightspace (D2L) — `brightspace_d2l`
- **SameSite cookie trap:** Out-of-page Electron `session.fetch()` omits Brightspace's `d2lSessionVal` / `d2lSecureSessionVal` cookies, causing HTTP 403. Always execute D2L API fetches inside the hidden same-origin Brightspace window.
- **Silent SAML re-entry:** When a manifest specifies `lms.ssoButtonPattern` (e.g. `"MyCarletonOne"`), landing on `/d2l/login` while the shared IdP cookie is still valid automatically clicks the SAML button to re-enter `/d2l/home` without prompting the user.
- **Submission status comes from "Work To Do":** `dropbox/folders/{id}/submissions/mysubmissions/` returns 403 for most folders on a student account (closed folders, release conditions), and `quizzes/{id}/attempts/` needs `Quizzing.GradeAttempts`. `GET /d2l/api/le/{v}/content/myItems/?orgUnitIdsCSV=…&startDateTime=…&endDateTime=…` works for students and returns `DateCompleted` / `IsExempt` for every dropbox (`ActivityType` 3) and quiz (`ActivityType` 4) with a due date. Its `ItemId` is *not* the folder or quiz id, so [`packages/core/src/lms-activity.ts`](../../packages/core/src/lms-activity.ts) matches items back by org unit + activity type + name (verified 1:1 on a live Carleton account; the due date breaks ties). Work To Do lists only items with a due date in its window, so when a course has several folders with one name it may list just one of them: the parser then requires the due date to match even for a lone item, or every same-named folder would inherit its "submitted". Without both date parameters the endpoint returns 400. Items it covers become `submissionTracked`, and the UI stops offering "Mark submitted" for them. Quizzes that are not placed in Content may be missing from it; those stay manual.
- **Grades link by `GradeItemId`:** dropbox folders and quizzes carry `GradeItemId`, which equals the grade row's `GradeObjectIdentifier`. Gradebook names often differ from the dropbox name, so link by id first and title second. Grade rows also carry instructor `Comments` (feedback).
- **Instructor without the classlist:** `classlist/` returns every enrolled student. Use `classlist/paged/?roleId=<id>` (the unpaged route ignores `roleId`) with the manifest's `lms.instructorRoleIds` (Carleton: `109`), and filter by `RoleId` again in the parser.
- **Unread counts:** `/{orgUnitId}/updates/myUpdates` gives `UnreadAssignmentFeedback`, `UnreadDiscussions`, `UnattemptedQuizzes` for the student; all three are accumulated across a course and its companion lab/tutorial shells and surfaced on the course header.
- **Availability windows (`StartDate` / `EndDate`):** Dropbox folders (`Availability.StartDate`, `Availability.EndDate`) and quizzes (`StartDate`, `EndDate`) populate `availableFrom` and `closesAt` (`DueAt`). Setting `submittable = false` for a future-opening item with no due date would trip `isAssessmentMissed`, so `submittable` tracks only closed/hidden state while `describeAvailabilityWindow` surfaces `"Opens …"`, `"Closes …"`, `"Late submissions open until …"`, or `"Closed"` only when it adds information beyond `due`.
- **Course announcements (`/news/`):** `parseBrightspaceAnnouncements` in [`packages/core/src/lms-activity.ts`](../../packages/core/src/lms-activity.ts) drops hidden/unpublished/draft items, strips HTML deterministically to plain text, caps body snippets (`1,200` chars) and announcement count (`25` per course), picks `StartDate → CreatedDate → LastModifiedDate` as `postedAt`, and ignores all user/author fields so zero classmate data reaches SQLite. Announcements upsert by `external_id` in the `announcements` table while preserving `dismissed` state across resyncs.
- **Deep links:** `/d2l/lms/dropbox/user/folder_submit_files.d2l?db={folderId}&ou={orgUnitId}` while the folder is open (403 before `StartDate` or after `EndDate`, so fall back to `folders_list.d2l?ou=`); `/d2l/lms/quizzing/user/quiz_summary.d2l?qi={quizId}&ou={orgUnitId}` for quizzes, `quizzes_list.d2l?ou=` for the course quiz list, and `/d2l/lms/news/main.d2l?ou={orgUnitId}` for announcements.
- **Resync keeps the student's edits:** `mergeSyncedAssessment` lets Brightspace win on what it reports but keeps notes, excusals, hand-entered scores and weights, and a manual "submitted" on untracked items. Course name, colour and instructor edits survive too.
- **Enrollment ordering:** D2L returns enrollments oldest-first; [`apps/server/src/brightspace/parser.ts`](../../apps/server/src/brightspace/parser.ts) sorts newest-first before applying the active-course cap.

### Ellucian Banner Self-Service (SSB) — `ellucian_banner_ssb`
Verified live against Carleton Central (`central.carleton.ca/prod/`):
1. **Per-request `SESSID` rotation:** Banner 8 SSB rotates its `SESSID` cookie on every HTTP response. **Never** run Banner requests with `Promise.all`—always execute sequentially (`for ... await`).
2. **The `p_idm_logout` / `wsignout1.0` trap:** Requesting a Banner sub-page with an expired `SESSID` returns a `<meta http-equiv="refresh" content="0;url=/prod/twbkwbis.p_idm_logout">` that redirects to the university IdP's global sign-out endpoint (`?wa=wsignout1.0`), killing the user's SSO session across all apps!
   - **Mitigation:** Before entering Banner, `fetchPortalPage(..., { clearOriginCookiesBeforeEntry: true })` deletes **only** cookies on Banner's origin (`central.carleton.ca`) while preserving the IdP session (`cufed.carleton.ca`), then loads `ssoEntryUrl` (`https://ssoman.carleton.ca/ssomanager/c/SSB`) to mint a fresh `SESSID` silently. Parsers check `isBannerSessionExpired(html)` and never follow `p_idm_logout`.
3. **Malformed Banner 8 / PL/SQL HTML traps (verified live on Carleton Central):**
   - `bwskfshd.P_CrseSchdDetl` emits `<th colspan="3" CLASS="ddtitle" scope="colgroup">...</th>` **directly inside `<table class="datadisplaytable">` with no `<tr>` wrapper**, and wraps `CRN` in `<ACRONYM>CRN</ACRONYM>:` (which strips to `"CRN :"` with a space before the colon).
   - `pkg_exam_class_list.p_exam_list` wraps the exam table inside an unclosed layout `<table>` and closes 12 of its 16 data cells with **mismatched `<td>...</th>` tags** (`<td align="left">COURSE</th>`).
   - [`packages/core/src/banner.ts`](../../packages/core/src/banner.ts) uses a linear HTML5-tolerant table/row/cell tokenizer (`extractRows`) and colon-trimming key normalizer (`normMetaKey`) so bare `<th>` headers, unclosed `<tr>`/`<td>`, and mismatched `<td>...</th>` cells always parse deterministically.
4. **Standard Banner SSB procedures reused across Banner universities:**
   - `bwskfshd.P_CrseSchdDetl` — Detailed schedule (courses, CRNs, lectures/labs/tutorials, buildings, rooms, instructors, date ranges).
   - `bwskogrd.P_ViewTermGrde` → `bwskogrd.P_ViewGrde` — Term selector & official final grades + program/standing metadata.
   - `bwskrsta.P_RegsStatusDisp` — Registration time-tickets and curriculum info.
   - `bwskoacc.P_ViewHold` — Administrative holds.
   - Optional school-specific exam schedule procedure (e.g. Carleton's `pkg_exam_class_list.p_exam_list`).

### CollegeSource uAchieve — `uachieve_audit`
- **Separate `/dashboard` and `/selfservice` SAML SPs (verified live on Carleton `carleton.uachieve.com`):** uAchieve runs `/dashboard` and `/selfservice` as distinct Tomcat webapps with separate `JSESSIONID` cookie paths and separate Spring Security SAML handshakes. Entering `/dashboard` only authenticates `/dashboard`; a subsequent `fetch("/selfservice/audit/list.html")` redirects same-origin to `/selfservice/saml/login;jsessionid=…` and returns HTTP 200 with an HTML-entity-encoded auto-POST form (`action="https&#x3a;&#x2f;&#x2f;cufed.carleton.ca&#x2f;adfs&#x2f;ls&#x2f;"` + `<input name="SAMLRequest">`), which bypasses naive `adfs/ls` substring checks.
- Always enter `${audit.origin}${audit.listPath}` (`/selfservice/audit/list.html`) directly so Chromium completes the `/selfservice` SAML POST in one hop, and treat `/saml/(login|sso)` URLs or `name="SAMLRequest"|"SAMLResponse"|"wresult"` HTML as `redirectedToSso` rather than an empty audit list.
- Once authenticated, sync locates the newest `read.html?...` link via `parseUAchieveLatestAuditLink` and parses requirement groups via `parseUAchieveAuditHtml`.

## High Schools

School profiles carry `level: "university" | "secondary"`. Secondary profiles have no `sis`/`audit`, so the SIS, exams, CGPA and Degree screens stay hidden; `letterGrades` + `failingGrade` give them their own grade labels.

### Ontario VLE boards (Brightspace)
- Ontario's Virtual Learning Environment is the Ministry's Brightspace at `https://<board>.elearningontario.ca`, one host per board, so the existing `brightspace_d2l` driver is reused unchanged. 53 boards are generated from `ONTARIO_VLE_BOARDS` in [`packages/core/src/universities.ts`](../../packages/core/src/universities.ts).
- Every host was checked live (Dec 2026) with `GET /d2l/login?noredirect=1`; the board name comes from that page's `<title>`, so it matches what students see. The D2L Ontario page lists boards but loads their URLs by script, so it isn't a usable source.
- **Sign-in provider (probed live, Dec 2026, in Electron with Hayzen's sign-in UA and client hints, no credentials):** 28 boards land on Microsoft Entra (`login.microsoftonline.com`) with the email field showing, 19 show the board's own Brightspace login page with buttons, Near North uses its own ADFS, and 5 land on Google sign-in: Halton DSB, Huron-Superior CDSB, Superior North CDSB, Upper Grand DSB and Windsor-Essex CDSB. **Google blocks sign-in from embedded browsers**, usually after the email step, so those five are tagged `signInProvider: "google"` and the UI warns and points to Google Classroom. Google's first page loaded without the block; past that is unverified without a real account.
- No `instructorRoleIds` are set for boards (role ids differ per board and are unknown), so instructor lookup is skipped.
- Not yet verified with a live board student account: the Brightspace parser assumptions (term names, course codes like `MCR3U-01`) came from university shells.

### Google Classroom — `google_classroom`
- **Why it's different:** Google refuses sign-in inside Electron/CEF, and Classroom's web app has no stable JSON a session cookie could reach. So Classroom uses the official **Classroom API** with installed-app OAuth (system browser + PKCE + `127.0.0.1` loopback), never the embedded partition. Setup: [operations/02_google-classroom.md](../operations/02_google-classroom.md).
- **Under-18 accounts:** Google Workspace for Education blocks unconfigured third-party apps for users designated under 18. Most high-school students will need their school admin to allow Hayzen. The consent page then never redirects back, so the loopback waits until cancel/timeout; the UI explains this while waiting.
- **It's an account, not a school:** Classroom sits next to any secondary profile (and alone in the `classroom` profile). Its rows use `course_gc_` / `asmt_gc_` / `src_gc_` / `ann_gc_` ids and the shared `applyBrightspaceSync(..., idPrefix: "gc")`, so a Brightspace sync never prunes Classroom rows and vice versa. Disconnecting the school leaves Classroom linked.
- **UTC due dates:** `dueDate`/`dueTime` are UTC. "11:59 PM" in Toronto arrives as the next day 04:59 UTC; the local date must come from the instant. proto3 JSON omits zero fields, so `dueTime: {}` is 00:00 UTC.
- **Stale classes:** teachers rarely archive, so `courseStates=ACTIVE` returns past years too. `selectActiveClassroomCourses` keeps classes with activity (course or coursework created/updated, or work due) in the last 120 days, newest first, capped at 15.
- **Grades:** `assignedGrade` is only visible once returned. `TOTAL_POINTS` courses weight each item by its share of all points, which reproduces Classroom's Σearned/Σpossible. `WEIGHTED_CATEGORIES` become Hayzen categories (`weight` is percent × 10,000 in the API) with item shares by points.
- **Privacy:** no roster scope; submissions are always `userId=me`; announcement author ids are ignored.
- Not yet verified against a live Classroom account; parsing is covered by fixtures shaped from the API reference.

## Adding a New University or Platform Driver

- **Adding a university that uses existing drivers (Brightspace / Banner / uAchieve):** Follow [CONTRIBUTING-UNIVERSITIES.md](../../CONTRIBUTING-UNIVERSITIES.md) and add a manifest entry in [`packages/core/src/universities.ts`](../../packages/core/src/universities.ts).
- **Adding a new platform driver (e.g. Canvas, Moodle, Workday, DegreeWorks):**
  1. Add the driver kind to `PlatformDriverKindSchema` in [`packages/contracts/src/domain.ts`](../../packages/contracts/src/domain.ts).
  2. Write pure, zero-DOM parsers in `packages/core/src/` with unit tests using anonymized fixtures (never commit real student data).
  3. Wire the driver into [`apps/server/src/connectors/university-sync.ts`](../../apps/server/src/connectors/university-sync.ts) reusing `bridge.fetchPortalPage`.
