import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  isTrustedRendererOrigin,
  parseWindowBounds,
  resolveAppProtocolPath,
  validateExternalHttpUrl,
} from "./security.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("desktop security & bounds helpers", () => {
  it("falls back safely when window-bounds.json contains non-numeric or NaN values", () => {
    expect(parseWindowBounds('{"width":"bad","height":null,"x":"oops","y":100}')).toEqual({
      width: 1240,
      height: 820,
    });
    expect(
      parseWindowBounds('{"width":500,"height":300,"x":10.6,"y":20.2,"maximized":true}'),
    ).toEqual({
      width: 820,
      height: 600,
      x: 11,
      y: 20,
      maximized: true,
    });
    expect(parseWindowBounds("not-json")).toEqual({ width: 1240, height: 820 });
  });

  it("restricts trusted renderer origins to app://hayzen (and exact devUrl in dev)", () => {
    expect(isTrustedRendererOrigin("app://hayzen/")).toBe(true);
    expect(isTrustedRendererOrigin("app://hayzen/courses/123")).toBe(true);
    expect(isTrustedRendererOrigin("app://evil/")).toBe(false);
    expect(isTrustedRendererOrigin("https://brightspace.example.edu/d2l/home")).toBe(false);
    expect(isTrustedRendererOrigin("http://localhost:5173/settings")).toBe(false);
    expect(isTrustedRendererOrigin("http://localhost:5173/settings", "http://localhost:5173")).toBe(
      true,
    );
    expect(isTrustedRendererOrigin("http://localhost:5174/", "http://localhost:5173")).toBe(false);
  });

  it("allows only valid http(s) URLs without control characters for shell.openExternal", () => {
    expect(validateExternalHttpUrl("https://example.edu/syllabus")).toBe(
      "https://example.edu/syllabus",
    );
    expect(validateExternalHttpUrl("javascript:alert(1)")).toBeNull();
    expect(validateExternalHttpUrl("file:///C:/Windows/System32/calc.exe")).toBeNull();
    expect(validateExternalHttpUrl("https://example.edu/\r\ninjected")).toBeNull();
    expect(validateExternalHttpUrl("http://")).toBeNull();
  });

  it("blocks path traversal, drive-letter escapes, and null bytes on app://hayzen", () => {
    const root = mkdtempSync(join(tmpdir(), "hayzen-app-proto-"));
    tempDirs.push(root);
    const webDist = join(root, "web-dist");
    mkdirSync(join(webDist, "assets"), { recursive: true });
    writeFileSync(join(webDist, "index.html"), "<html></html>");
    writeFileSync(join(webDist, "assets", "app.js"), "console.log(1);");
    writeFileSync(join(root, "secret.txt"), "top-secret");

    expect(resolveAppProtocolPath(webDist, "app://hayzen/assets/app.js")).toEqual({
      ok: true,
      filePath: join(webDist, "assets", "app.js"),
    });
    // SPA route falls back to index.html
    expect(resolveAppProtocolPath(webDist, "app://hayzen/courses/comp3005")).toEqual({
      ok: true,
      filePath: join(webDist, "index.html"),
    });
    // Traversal attempts must NEVER resolve outside webDist
    expect(resolveAppProtocolPath(webDist, "app://hayzen/%2e%2e/secret.txt")).toEqual({
      ok: true,
      filePath: join(webDist, "index.html"),
    });
    expect(resolveAppProtocolPath(webDist, "app://hayzen/..%5csecret.txt")).toEqual({
      ok: true,
      filePath: join(webDist, "index.html"),
    });
    expect(resolveAppProtocolPath(webDist, "app://hayzen/C:/Windows/win.ini")).toEqual({
      ok: true,
      filePath: join(webDist, "index.html"),
    });
    // Null bytes, malformed URI encoding, and wrong hostnames are rejected
    expect(resolveAppProtocolPath(webDist, "app://hayzen/index.html%00.png")).toMatchObject({
      ok: false,
      status: 400,
    });
    expect(resolveAppProtocolPath(webDist, "app://hayzen/%E0%A4%A")).toMatchObject({
      ok: false,
      status: 400,
    });
    expect(resolveAppProtocolPath(webDist, "app://other/index.html")).toMatchObject({
      ok: false,
      status: 404,
    });
  });
});
