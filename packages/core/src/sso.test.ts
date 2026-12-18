import { describe, expect, it } from "vitest";
import type { Connection } from "@hayzen/contracts";
import {
  classifySsoPageState,
  configuredProvidersForUniversity,
  finalizeInterruptedConnection,
  isBrightspaceLoginUrl,
  isPlatformSignInCompleteUrl,
  isPortalOriginReady,
  isSsoBouncePath,
  isSsoIdpUrl,
  isSsoLogoutUrl,
  mapWithConcurrency,
  markConnectionSyncing,
  transitionConnection,
} from "./index.js";

describe("SSO URL predicates", () => {
  it("recognizes IdP, MFA, and CAS redirect URLs vs authenticated targets", () => {
    expect(isSsoIdpUrl("https://cufed.carleton.ca/adfs/ls/?SAMLRequest=abc", "carleton")).toBe(
      true,
    );
    expect(isSsoIdpUrl("https://login.microsoftonline.com/common/oauth2/authorize")).toBe(true);
    expect(isSsoIdpUrl("https://api-1234.duosecurity.com/frame/v4/auth/prompt")).toBe(true);
    expect(isSsoIdpUrl("https://cas6.carleton.ca/cas/wsfedredirect?service=x")).toBe(true);
    expect(
      isSsoIdpUrl("https://brightspace.carleton.ca/d2l/login?target=%2fd2l%2fhome", "carleton"),
    ).toBe(true);

    expect(isSsoIdpUrl("https://brightspace.carleton.ca/d2l/home", "carleton")).toBe(false);
    expect(isSsoIdpUrl("https://central.carleton.ca/prod/twbkwbis.P_GenMenu", "carleton")).toBe(
      false,
    );
    expect(
      isSsoIdpUrl("https://carleton.uachieve.com/selfservice/audit/list.html", "carleton"),
    ).toBe(false);
    expect(isSsoIdpUrl("not-a-url")).toBe(false);
  });

  it("distinguishes intermediate SAML/logout bounces from ready portal origins", () => {
    expect(
      isSsoBouncePath("https://carleton.uachieve.com/dashboard/saml/login;jsessionid=123"),
    ).toBe(true);
    expect(isSsoBouncePath("https://carleton.uachieve.com/dashboard/general/loginroute.html")).toBe(
      true,
    );
    expect(isSsoBouncePath("https://ssoman.carleton.ca/ssomanager/c/SSB")).toBe(true);
    expect(isSsoLogoutUrl("https://central.carleton.ca/prod/twbkwbis.p_idm_logout")).toBe(true);
    expect(isSsoLogoutUrl("https://cufed.carleton.ca/adfs/ls/?wa=wsignout1.0")).toBe(true);
    expect(isSsoLogoutUrl("https://central.carleton.ca/prod/twbkwbis.P_%49dm_Logout")).toBe(true);
    expect(isSsoLogoutUrl("https://central.carleton.ca/prod/twbkwbis.P_%2549dm_Logout")).toBe(true);
    expect(
      isSsoLogoutUrl("https://www.uocampus.uottawa.ca/psc/x/EMPLOYEE/SA/c/A.B.GBL?cmd=%6Cogout"),
    ).toBe(true);
    expect(isSsoLogoutUrl("https://cufed.carleton.ca/adfs/ls/?wa=wsignout1%2E0")).toBe(true);
    expect(isSsoLogoutUrl("https://central.carleton.ca/prod/bwskfshd.P_CrseSchd?x=%E0%A4%A")).toBe(
      true,
    );
    expect(
      isSsoLogoutUrl("https://central.carleton.ca/prod/bwskfshd.P_CrseSchd?term=202630&q=a%20b"),
    ).toBe(false);

    expect(
      isPortalOriginReady(
        "https://carleton.uachieve.com/selfservice/audit/list.html",
        "https://carleton.uachieve.com",
      ),
    ).toBe(true);
    expect(
      isPortalOriginReady(
        "https://carleton.uachieve.com/dashboard/saml/login",
        "https://carleton.uachieve.com",
      ),
    ).toBe(false);
    expect(
      isPortalOriginReady(
        "https://central.carleton.ca/prod/twbkwbis.p_idm_logout",
        "https://central.carleton.ca",
      ),
    ).toBe(false);
    expect(
      isPortalOriginReady("https://cufed.carleton.ca/adfs/ls/", "https://central.carleton.ca"),
    ).toBe(false);
  });

  it("checks Brightspace login URLs and per-platform sign-in completion URLs", () => {
    expect(
      isBrightspaceLoginUrl(
        "https://brightspace.carleton.ca/d2l/login?sessionExpired=0",
        "carleton",
      ),
    ).toBe(true);
    expect(isBrightspaceLoginUrl("https://brightspace.carleton.ca/d2l/home", "carleton")).toBe(
      false,
    );

    expect(
      isPlatformSignInCompleteUrl(
        "https://brightspace.carleton.ca/d2l/home",
        "carleton",
        "brightspace",
      ),
    ).toBe(true);
    expect(
      isPlatformSignInCompleteUrl(
        "https://central.carleton.ca/prod/twbkwbis.P_GenMenu",
        "carleton",
        "banner_sis",
      ),
    ).toBe(true);
    expect(
      isPlatformSignInCompleteUrl(
        "https://central.carleton.ca/prod/twbkwbis.p_idm_logout",
        "carleton",
        "banner_sis",
      ),
    ).toBe(false);
    expect(
      isPlatformSignInCompleteUrl(
        "https://carleton.uachieve.com/selfservice/audit/list.html",
        "carleton",
        "uachieve_audit",
      ),
    ).toBe(true);
    expect(
      isPlatformSignInCompleteUrl(
        "https://uottawa.brightspace.com/d2l/home",
        "uottawa",
        "banner_sis",
      ),
    ).toBe(false);
  });
});

describe("classifySsoPageState", () => {
  it("keeps waiting on ADFS / SAML auto-POST forms instead of failing as interactive login", () => {
    expect(
      classifySsoPageState({
        url: "https://cufed.carleton.ca/adfs/ls/?wa=wsignin1.0",
        expectedOrigin: "https://central.carleton.ca",
        universityId: "carleton",
        hasSamlAutoPostForm: true,
        hasInteractiveLoginPrompt: false,
      }),
    ).toBe("transit_autopost");

    expect(
      classifySsoPageState({
        url: "https://carleton.uachieve.com/dashboard/saml/login",
        expectedOrigin: "https://carleton.uachieve.com",
        universityId: "carleton",
        hasSamlAutoPostForm: true,
        hasInteractiveLoginPrompt: false,
      }),
    ).toBe("transit_autopost");
  });

  it("detects genuine interactive IdP login prompts cleanly", () => {
    expect(
      classifySsoPageState({
        url: "https://cufed.carleton.ca/adfs/ls/?SAMLRequest=abc",
        expectedOrigin: "https://central.carleton.ca",
        universityId: "carleton",
        hasSamlAutoPostForm: false,
        hasInteractiveLoginPrompt: true,
      }),
    ).toBe("interactive_prompt");
  });

  it("clicks Brightspace SSO button once and avoids looping if already clicked", () => {
    expect(
      classifySsoPageState({
        url: "https://brightspace.carleton.ca/d2l/login?sessionExpired=0",
        expectedOrigin: "https://brightspace.carleton.ca",
        universityId: "carleton",
        isBrightspace: true,
        hasSamlAutoPostForm: false,
        hasInteractiveLoginPrompt: true,
        isSsoButtonPresent: true,
        ssoButtonAlreadyClicked: false,
      }),
    ).toBe("transit_sso_button");

    expect(
      classifySsoPageState({
        url: "https://brightspace.carleton.ca/d2l/login?sessionExpired=0",
        expectedOrigin: "https://brightspace.carleton.ca",
        universityId: "carleton",
        isBrightspace: true,
        hasSamlAutoPostForm: false,
        hasInteractiveLoginPrompt: true,
        isSsoButtonPresent: true,
        ssoButtonAlreadyClicked: true,
      }),
    ).toBe("interactive_prompt");
  });

  it("immediately flags Banner logout bounces", () => {
    expect(
      classifySsoPageState({
        url: "https://central.carleton.ca/prod/bwskfshd.P_CrseSchdDetl",
        expectedOrigin: "https://central.carleton.ca",
        universityId: "carleton",
        hasSamlAutoPostForm: false,
        hasInteractiveLoginPrompt: false,
        hasBannerLogoutMarker: true,
      }),
    ).toBe("logout_bounce");
  });

  it("recognizes landed states for both Brightspace and portals", () => {
    expect(
      classifySsoPageState({
        url: "https://brightspace.carleton.ca/d2l/home",
        expectedOrigin: "https://brightspace.carleton.ca",
        universityId: "carleton",
        isBrightspace: true,
        hasSamlAutoPostForm: false,
        hasInteractiveLoginPrompt: false,
      }),
    ).toBe("landed");

    expect(
      classifySsoPageState({
        url: "https://central.carleton.ca/prod/twbkwbis.P_GenMenu",
        expectedOrigin: "https://central.carleton.ca",
        universityId: "carleton",
        hasSamlAutoPostForm: false,
        hasInteractiveLoginPrompt: false,
      }),
    ).toBe("landed");
  });
});

describe("connection state transitions & concurrency", () => {
  it("lists configured providers per university manifest", () => {
    expect(configuredProvidersForUniversity("carleton")).toEqual([
      "brightspace",
      "banner_sis",
      "uachieve_audit",
    ]);
    // uOttawa: Brightspace + uoCampus (PeopleSoft) in the SIS row + My Academic Requirements in the audit row.
    expect(configuredProvidersForUniversity("uottawa")).toEqual([
      "brightspace",
      "banner_sis",
      "uachieve_audit",
    ]);
  });

  it("transitions connections truthfully across connected, needs_reauth, error, and not_configured", () => {
    const t1 = "2026-10-01T10:00:00.000Z";
    const t2 = "2026-10-01T11:00:00.000Z";
    const t3 = "2026-10-01T12:00:00.000Z";

    const connected = transitionConnection(undefined, "banner_sis", "carleton", {
      kind: "connected",
      syncedAt: t1,
      courseCount: 5,
    });
    expect(connected).toEqual({
      provider: "banner_sis",
      universityId: "carleton",
      state: "connected",
      lastSuccessAt: t1,
      lastAttemptAt: t1,
      courseCount: 5,
    });

    // Needs reauth preserves lastSuccessAt and courseCount while recording an error message
    const reauth = transitionConnection(connected!, "banner_sis", "carleton", {
      kind: "needs_reauth",
      attemptAt: t2,
      error: "Session expired.",
    });
    expect(reauth).toEqual({
      provider: "banner_sis",
      universityId: "carleton",
      state: "needs_reauth",
      lastSuccessAt: t1,
      lastAttemptAt: t2,
      error: "Session expired.",
      courseCount: 5,
    });

    // Marking syncing clears stale error while keeping lastSuccessAt
    const syncing = markConnectionSyncing(reauth!, "banner_sis", "carleton", t3);
    expect(syncing.state).toBe("syncing");
    expect(syncing.error).toBeUndefined();
    expect(syncing.lastSuccessAt).toBe(t1);

    // Finalizing an interrupted syncing connection turns it into an error, never leaving syncing
    const finalized = finalizeInterruptedConnection(syncing, t3, "Sync cancelled.");
    expect(finalized.state).toBe("error");
    expect(finalized.error).toBe("Sync cancelled.");
    expect(finalized.lastSuccessAt).toBe(t1);

    // Terminal states are unchanged by finalizeInterruptedConnection
    expect(finalizeInterruptedConnection(connected!, t3, "ignored")).toEqual(connected);

    // Unconfigured platforms return null
    expect(
      transitionConnection(undefined, "uachieve_audit", "uottawa", { kind: "not_configured" }),
    ).toBeNull();
  });

  it("caps concurrency cleanly in mapWithConcurrency while preserving order", async () => {
    let active = 0;
    let peak = 0;
    const out = await mapWithConcurrency([1, 2, 3, 4, 5, 6], 2, async (n) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 15));
      active -= 1;
      return n * 10;
    });
    expect(peak).toBeLessThanOrEqual(2);
    expect(out).toEqual([10, 20, 30, 40, 50, 60]);
  });

  it("never drops lastSuccessAt when transitioning to error", () => {
    const prev: Connection = {
      provider: "uachieve_audit",
      universityId: "carleton",
      state: "connected",
      lastSuccessAt: "2026-09-20T09:00:00.000Z",
      lastAttemptAt: "2026-09-20T09:00:00.000Z",
      courseCount: 12,
    };
    const next = transitionConnection(prev, "uachieve_audit", "carleton", {
      kind: "error",
      attemptAt: "2026-09-21T09:00:00.000Z",
      error: "HTTP 503",
    });
    expect(next?.state).toBe("error");
    expect(next?.lastSuccessAt).toBe("2026-09-20T09:00:00.000Z");
    expect(next?.error).toBe("HTTP 503");
  });
});
