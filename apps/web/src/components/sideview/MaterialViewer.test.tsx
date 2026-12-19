import type { CourseId, MaterialId } from "@hayzen/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { onFlashcardsChanged } from "~/lib/flashcardEvents";
import type { RpcTransport } from "~/rpc/client";
import {
  AiNotesToggle,
  AnnotationTagFilter,
  createMaterialFlashcard,
  NoteComposer,
} from "./MaterialViewer";

describe("NoteComposer", () => {
  it("wraps tag chips and places Cancel/Save in their own action row so they fit inside the 300px panel", () => {
    const html = renderToStaticMarkup(
      createElement(NoteComposer, {
        note: { text: "Check B+ tree split rule", tag: "note" },
        page: 2,
        busy: false,
        onChange: () => undefined,
        onCancel: () => undefined,
        onSubmit: () => undefined,
      }),
    );

    const tagsMatch = /<div[^>]*data-note-tags[^>]*>([\s\S]*?)<\/div>/.exec(html);
    const actionsMatch = /<div[^>]*data-note-actions[^>]*>([\s\S]*?)<\/div>/.exec(html);

    expect(tagsMatch).not.toBeNull();
    expect(tagsMatch?.[0]).toContain("flex-wrap");
    expect(tagsMatch?.[1]).toContain("Key");
    expect(tagsMatch?.[1]).toContain("Confused");
    expect(tagsMatch?.[1]).toContain("Exam");
    expect(tagsMatch?.[1]).toContain("Formula");
    expect(tagsMatch?.[1]).toContain("Note");
    expect(tagsMatch?.[1]).not.toContain("Cancel");
    expect(tagsMatch?.[1]).not.toContain("Save");

    expect(actionsMatch).not.toBeNull();
    expect(actionsMatch?.[1]).toContain("Cancel");
    expect(actionsMatch?.[1]).toContain("Save");
  });
});

describe("AnnotationTagFilter", () => {
  it("renders visible text labels (not color-only sr-only dots) in a wrapping 24px-tall group", () => {
    const html = renderToStaticMarkup(
      createElement(AnnotationTagFilter, {
        tagFilter: "confused",
        onChange: () => undefined,
      }),
    );

    expect(html).toContain("flex-wrap");
    expect(html).not.toContain("sr-only");
    expect(html).not.toContain("size-5");
    expect(html).toContain("h-6");
    for (const label of ["Key", "Confused", "Exam", "Formula"]) {
      expect(html).toContain(label);
    }
    expect(html).toContain('aria-pressed="true"');
  });
});

describe("AiNotesToggle", () => {
  it("renders nothing when there are zero AI notes", () => {
    expect(
      renderToStaticMarkup(
        createElement(AiNotesToggle, { aiCount: 0, showAi: true, onToggle: () => undefined }),
      ),
    ).toBe("");
  });

  it("shows visible AI label, count, and state-aware aria-label when AI notes exist", () => {
    const shown = renderToStaticMarkup(
      createElement(AiNotesToggle, { aiCount: 3, showAi: true, onToggle: () => undefined }),
    );
    expect(shown).toContain('aria-label="Hide AI notes"');
    expect(shown).toContain('aria-pressed="true"');
    expect(shown).toContain(">AI<");
    expect(shown).toContain(">3<");

    const hidden = renderToStaticMarkup(
      createElement(AiNotesToggle, { aiCount: 3, showAi: false, onToggle: () => undefined }),
    );
    expect(hidden).toContain('aria-label="Show AI notes"');
    expect(hidden).toContain('aria-pressed="false"');
  });
});

describe("createMaterialFlashcard", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("notifies flashcard listeners after creating a card so sidebar due badges stay in sync", async () => {
    vi.stubGlobal("window", new EventTarget());
    const listener = vi.fn();
    const off = onFlashcardsChanged(listener);
    const call = vi.fn(async () => ({ cards: [] }));
    const transport = { call } as unknown as Pick<RpcTransport, "call">;

    const created = await createMaterialFlashcard(
      transport,
      { id: "mat_1" as MaterialId, courseId: "crs_1" as CourseId },
      { front: "What is a B+ tree?", back: "A balanced search tree", pageNumber: 2, tag: "key" },
    );

    off();
    expect(created).toBe(true);
    expect(call).toHaveBeenCalledWith("flashcards.create", {
      cards: [
        {
          materialId: "mat_1",
          courseId: "crs_1",
          pageNumber: 2,
          front: "What is a B+ tree?",
          back: "A balanced search tree",
          tags: ["key"],
        },
      ],
    });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("does not notify listeners if flashcards.create fails", async () => {
    vi.stubGlobal("window", new EventTarget());
    const listener = vi.fn();
    const off = onFlashcardsChanged(listener);
    const call = vi.fn(async () => {
      throw new Error("boom");
    });
    const transport = { call } as unknown as Pick<RpcTransport, "call">;

    await expect(
      createMaterialFlashcard(
        transport,
        { id: "mat_1" as MaterialId },
        { front: "Q", back: "A", pageNumber: 1 },
      ),
    ).rejects.toThrow("boom");

    off();
    expect(listener).not.toHaveBeenCalled();
  });
});
