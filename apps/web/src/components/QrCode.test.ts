import { describe, expect, it } from "vitest";
import { buildQrSvgPath } from "./QrCode";

describe("buildQrSvgPath", () => {
  it("encodes an iPad pairing URL into a valid SVG path with a 3-module quiet zone", () => {
    const url = "http://192.168.1.42:47821/ipad?code=AbCdEfGhIjKlMnOpQrStUvWx";
    const { modules, path } = buildQrSvgPath(url);
    expect(modules).toBeGreaterThanOrEqual(27);
    expect(path.startsWith("M3,3h7v1h-7z")).toBe(true); // top-left finder pattern starts after 3-module quiet zone
    expect(path).not.toContain("M0,");
    expect(path).not.toContain("M1,");
    expect(path).not.toContain("M2,");
  });
});
