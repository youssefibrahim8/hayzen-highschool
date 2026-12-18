import { describe, expect, it } from "vitest";
import {
  expandSlashCommand,
  filterSlashCommands,
  parseSlashQuery,
  SLASH_COMMANDS,
} from "./slashCommands";

describe("composer slash commands", () => {
  it("opens only on a single leading /token without whitespace", () => {
    expect(parseSlashQuery("/")).toBe("");
    expect(parseSlashQuery("/gr")).toBe("gr");
    expect(parseSlashQuery("/WhatIf")).toBe("whatif");
    expect(parseSlashQuery("/whatif COMP 2404")).toBeNull();
    expect(parseSlashQuery("/today ")).toBeNull();
    expect(parseSlashQuery("hello /today")).toBeNull();
    expect(parseSlashQuery(" /today")).toBeNull();
    expect(parseSlashQuery("/today\nmore")).toBeNull();
  });

  it("ranks exact and prefix matches ahead of keyword and description matches", () => {
    expect(filterSlashCommands("")).toEqual(SLASH_COMMANDS);
    expect(filterSlashCommands("gr").map((c) => c.command)[0]).toBe("grades");
    expect(filterSlashCommands("cgpa").map((c) => c.command)).toEqual(["whatif", "degree"]);
    expect(filterSlashCommands("clear").map((c) => c.command)).toEqual(["new"]);
    expect(filterSlashCommands("zzzz")).toEqual([]);
  });

  it("expands direct commands and arguments into prompts or actions", () => {
    expect(expandSlashCommand("/new")).toMatchObject({
      kind: "action",
      command: { command: "new" },
    });
    expect(expandSlashCommand("/new something")).toBeNull();

    const today = expandSlashCommand("/today");
    expect(today?.kind).toBe("prompt");
    if (today?.kind === "prompt") expect(today.prompt).toContain("schedule today");

    const whatifWithArgs = expandSlashCommand("/whatif COMP 2404 A-");
    expect(whatifWithArgs?.kind).toBe("prompt");
    if (whatifWithArgs?.kind === "prompt") expect(whatifWithArgs.prompt).toContain("COMP 2404 A-");

    // Bare fill-mode commands don't send incomplete templates on raw submit.
    expect(expandSlashCommand("/whatif")).toBeNull();
    expect(expandSlashCommand("/unknown")).toBeNull();
    expect(expandSlashCommand("What is due today?")).toBeNull();
  });
});
