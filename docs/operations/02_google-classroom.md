# 02 · Google Classroom OAuth setup

Google Classroom is the one connector that does **not** use Hayzen's embedded sign-in window. Google refuses sign-in inside embedded browsers (Electron included), and Classroom data is only reachable through the official Classroom API. So Hayzen uses Google's installed-app OAuth flow: the student's default browser, PKCE, and a one-shot loopback callback on `127.0.0.1` ([`apps/server/src/classroom/google-oauth.ts`](../../apps/server/src/classroom/google-oauth.ts)).

That flow needs a Google OAuth client. Builds without one still run; the Classroom row just says it isn't available in this build.

## One-time setup (maintainer)

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project (e.g. "Hayzen").
2. **APIs & Services → Library:** enable **Google Classroom API**.
3. **Google Auth Platform → Branding / Audience:** user type **External**, app name "Hayzen", support email, the hayzen.ca home page and privacy policy links.
4. **Data access:** add exactly these scopes (all read-only, student view, no rosters):
   - `https://www.googleapis.com/auth/classroom.courses.readonly`
   - `https://www.googleapis.com/auth/classroom.coursework.me.readonly`
   - `https://www.googleapis.com/auth/classroom.announcements.readonly`
   - `openid`, `email` (to show which Google account is linked)
5. **Clients → Create client → Application type: Desktop app.** Copy the client ID and client secret. For Desktop clients Google treats the secret as non-confidential (it ships inside every installer), but its token endpoint still requires it.
6. Add them as repository secrets `HAYZEN_GOOGLE_CLIENT_ID` and `HAYZEN_GOOGLE_CLIENT_SECRET`. The release workflow passes them to `pnpm build`, and [`apps/desktop/scripts/build.mjs`](../../apps/desktop/scripts/build.mjs) bakes them into `main.cjs`.

For local testing, set the same two variables in your shell before `pnpm dev` (or at runtime before launching a build; a runtime value wins over the baked-in one).

## Publishing status and verification

- While the consent screen is in **Testing**, only listed test users can connect, and refresh tokens expire after 7 days.
- Classroom coursework and announcement scopes are **sensitive** scopes. Moving to **In production** requires Google's verification (app review, privacy policy, a short demo video of the consent flow and how data is used). Until then Google shows an "unverified app" screen, and capped user counts apply.

## What students run into (not bugs)

- **Under-18 school accounts:** Google Workspace for Education blocks unconfigured third-party apps for users designated under 18. The student sees "Access blocked" and can request access; a school admin must set Hayzen to *Limited* or *Trusted* in Admin console → Security → API controls → App access control. Hayzen can't work around this, and the UI says so.
- **Classroom API disabled for the domain:** the API answers `403 @ClassroomApiDisabled`. Hayzen shows "Your school has turned off Google Classroom access for apps."
- **Partial consent:** Google lets students untick scopes. Without classes + own coursework, Hayzen refuses the grant and asks them to connect again.
