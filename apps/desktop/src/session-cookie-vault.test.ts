import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Cookie } from "electron";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createSessionCookieVault,
  pickSessionCookies,
  SESSION_SNAPSHOT_MAX_AGE_MS,
  toCookieSetDetails,
  type SessionCookieCipher,
} from "./session-cookie-vault.js";

const xorCipher = (available = true): SessionCookieCipher => ({
  isAvailable: () => available,
  encrypt: (plain) => Buffer.from(Buffer.from(plain, "utf8").map((b) => b ^ 0x5a)),
  decrypt: (data) => Buffer.from(data.map((b) => b ^ 0x5a)).toString("utf8"),
});

const cookie = (over: Partial<Cookie>): Cookie => ({
  name: "d2lSessionVal",
  value: "abc",
  domain: "brightspace.example.ca",
  hostOnly: true,
  path: "/",
  secure: true,
  httpOnly: true,
  session: true,
  sameSite: "lax",
  ...over,
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "hayzen-vault-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("pickSessionCookies", () => {
  it("keeps only expiry-less cookies with a value", () => {
    const picked = pickSessionCookies([
      cookie({}),
      cookie({ name: "_ga", expirationDate: 2_000_000_000, session: false }),
      cookie({ name: "empty", value: "" }),
    ]);
    expect(picked.map((c) => c.name)).toEqual(["d2lSessionVal"]);
  });
});

describe("toCookieSetDetails", () => {
  it("omits domain for host-only cookies so __Host- cookies stay valid", () => {
    const [saved] = pickSessionCookies([cookie({ name: "__Host-x" })]);
    expect(toCookieSetDetails(saved!)).toEqual({
      url: "https://brightspace.example.ca/",
      name: "__Host-x",
      value: "abc",
      path: "/",
      secure: true,
      httpOnly: true,
      sameSite: "lax",
    });
  });

  it("keeps domain cookies scoped to the parent domain", () => {
    const [saved] = pickSessionCookies([
      cookie({ domain: ".carleton.ca", hostOnly: false, path: "/adfs" }),
    ]);
    const details = toCookieSetDetails(saved!);
    expect(details.url).toBe("https://carleton.ca/adfs");
    expect(details.domain).toBe(".carleton.ca");
    expect(details.expirationDate).toBeUndefined();
  });
});

describe("createSessionCookieVault", () => {
  it("round-trips cookies through an encrypted file", () => {
    const vault = createSessionCookieVault(dir, xorCipher());
    const saved = pickSessionCookies([cookie({})]);
    vault.save("carleton", saved);

    const [file] = readdirSync(dir);
    expect(file).toBe("university-session-carleton.enc");
    expect(readFileSync(join(dir, file!), "utf8")).not.toContain("d2lSessionVal");
    expect(vault.load("carleton")).toEqual(saved);
  });

  it("never writes cookies when OS encryption is unavailable", () => {
    createSessionCookieVault(dir, xorCipher(false)).save(
      "carleton",
      pickSessionCookies([cookie({})]),
    );
    expect(readdirSync(dir)).toEqual([]);
  });

  it("drops snapshots older than the max age", () => {
    let now = 1_000_000;
    const vault = createSessionCookieVault(dir, xorCipher(), () => now);
    vault.save("carleton", pickSessionCookies([cookie({})]));
    now += SESSION_SNAPSHOT_MAX_AGE_MS + 1;
    expect(vault.load("carleton")).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("deletes the file when saving an empty jar and on clear", () => {
    const vault = createSessionCookieVault(dir, xorCipher());
    vault.save("carleton", pickSessionCookies([cookie({})]));
    vault.save("carleton", []);
    expect(readdirSync(dir)).toEqual([]);
    vault.save("carleton", pickSessionCookies([cookie({})]));
    vault.clear("carleton");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("treats an undecryptable file as no session", () => {
    createSessionCookieVault(dir, xorCipher()).save("carleton", pickSessionCookies([cookie({})]));
    const broken = createSessionCookieVault(dir, {
      ...xorCipher(),
      decrypt: () => {
        throw new Error("bad key");
      },
    });
    expect(broken.load("carleton")).toEqual([]);
  });
});
