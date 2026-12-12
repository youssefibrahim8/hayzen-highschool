# Glossary

Shared domain terms used consistently across `packages/contracts`, `packages/core`, `apps/server`, `apps/desktop`, and `apps/web`.

- **Semester (`SemesterView`)** — The single organized read model for the active database (`demo` or `real`), containing courses, assessments, class meetings, official exams, transcript history, holds, student profile, degree audit, tasks, Inbox changes, evidence sources, and platform connections.
- **Origin (`demo` | `real`)** — Which isolated SQLite file is currently mounted (`demo.db` vs `hayzen.db`). Demo data never mixes with real student records.
- **University Manifest (`UniversityProfile`)** — Declarative configuration for a university in `packages/core/src/universities.ts` naming its grading scale, GPA point map, shared SSO IdP host, and platform drivers (`lms`, `sis`, `audit`).
- **Connector Driver** — Reusable integration for a shared higher-ed platform (`brightspace_d2l`, `ellucian_banner_ssb`, `uachieve_audit`, `peoplesoft_cs`, and future `canvas_lms` / `moodle_lms`). Multiple universities share the same driver.
- **Course** — An enrolled class for the active term, enriched across LMS (Brightspace org ID, live assessments) and SIS (CRN, section, instructor, weekly meetings).
- **Assessment** — A graded or upcoming deliverable (assignment, quiz, lab, project, exam) with optional weight, score, `DueAt`, grading category, and linked `SourceId`s.
- **DueAt** — Structured deadline object carrying an IANA timezone (`America/Toronto`), calendar `date`, optional exact `instant`, and `dateOnly` flag—never a bare ambiguous `Date`.
- **ClassMeeting** — A recurring weekly lecture, lab, tutorial, or seminar block (day, 24h `HH:MM` start/end, building/room, instructor, CRN, date range).
- **ExamEvent** — An officially scheduled exam synced from the university SIS (exact date, start/end time, duration, building/room, seat rows, delivery mode).
- **TranscriptCourse** — A completed graded course from a previous term used by the deterministic CGPA engine.
- **DegreeAudit (`DegreeAuditSummary`)** — Parsed requirement progress from a degree audit system (`myAudit` / uAchieve): earned vs required credits, overall/major GPA, and open requirements.
- **Source** — An immutable evidence record (syllabus excerpt, Brightspace announcement, Banner schedule/exam/grades snapshot, uAchieve audit) with optional UTF-16 `QuoteAnchor` that AI replies cite as `[S:<sourceId>]`.
- **Change & Receipt** — Every AI suggestion or conflicting sync update enters the Inbox as a pending `Change`. Approving or dismissing writes an atomic `Receipt` storing the exact prior entity snapshot so Undo reverses cleanly in one SQLite transaction.
- **SecretStore** — OS-encrypted key-value store (`ElectronSafeStorage`) keeping API keys and OAuth credentials strictly outside the renderer and LLM context.
