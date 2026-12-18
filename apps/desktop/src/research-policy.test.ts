import { it, expect } from "vitest";
import { allowedPage, searchUrl } from "./research-policy.js";
it("isolates university pages and research destinations", () => {
  expect(allowedPage("https://carleton.ca/registrar/deferral/", true)).toBe(true);
  expect(allowedPage("https://carleton.ca/registrar/deferral/?next=other", true)).toBe(false);
  expect(allowedPage("https://central.carleton.ca/", true)).toBe(false);
  expect(allowedPage(searchUrl("pyramids & sections", false, true), true)).toBe(true);
  expect(new URL(searchUrl("pyramids & sections", false, true)).searchParams.get("search")).toBe(
    "pyramids & sections",
  );
  const campus = "https://campus.example.org";
  expect(allowedPage(campus + "/course", false, campus)).toBe(true);
  expect(allowedPage(campus + "/logout", false, campus)).toBe(false);
  expect(allowedPage(searchUrl("a & b", true), false, campus)).toBe(false);
  expect(allowedPage(searchUrl("a & b", true), true)).toBe(true);
  expect(new URL(searchUrl("a & b")).searchParams.get("q")).toBe("a & b");
  for (const url of [
    "https://youtube.com.example.org",
    campus,
    "https://localhost",
    "https://user@youtube.com",
    "http://127.0.0.1",
    "file:///tmp",
    "app://hayzen",
    "javascript:1",
  ]) {
    expect(allowedPage(url, true)).toBe(false);
  }
});
