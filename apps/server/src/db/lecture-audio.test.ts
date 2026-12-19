import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CourseMaterial, LectureAudioSave, MaterialId } from "@hayzen/contracts";
import { describe, expect, it } from "vitest";
import { SqliteEngine } from "./sqlite-engine.js";

const syntheticId = "synthetic_audio_notebook" as MaterialId;
// Stand-in binary used only to exercise atomic storage. Browser proof records real synthetic
// Opus/WebM frames; these bytes must not be treated as a decodable audio fixture.
const webmHeaderOnly = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x00, 0x00]).toString("base64");

function material(id: MaterialId): CourseMaterial {
  return {
    id,
    sourceKind: "lecture_note",
    title: "Synthetic Lecture",
    mimeType: "text/plain",
    downloadState: "indexed",
    pageCount: 1,
    updatedAt: "2026-01-01T00:00:00Z",
  } as CourseMaterial;
}

function exercise(run: (engine: SqliteEngine, dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "hayzen-audio-test-"));
  const engine = new SqliteEngine(dir);
  try {
    engine.clearDemo();
    engine.upsertMaterial(material(syntheticId));
    run(engine, dir);
  } finally {
    engine.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function draft(engine: SqliteEngine): LectureAudioSave {
  return {
    materialId: syntheticId,
    id: randomUUID(),
    generation: engine.getLectureAudioStatus(syntheticId).generation,
    content: webmHeaderOnly,
    durationMs: 7_000,
    cues: [],
  };
}

describe("local lecture audio", () => {
  it("commits audio with only valid note timestamps and reads it after a restart, not as a material", () => {
    exercise((engine, dir) => {
      const note = engine.upsertAnnotation({
        materialId: syntheticId,
        pageNumber: 1,
        kind: "note",
        comment: "Fake note to replay",
      }).annotation;
      const wrong = engine.upsertAnnotation({
        materialId: syntheticId,
        pageNumber: 1,
        kind: "ai_note",
        layer: "ai",
      }).annotation;
      const input = {
        ...draft(engine),
        cues: [
          { annotationId: note.id, offsetMs: 2_400 },
          { annotationId: note.id, offsetMs: 3_900 },
          { annotationId: wrong.id, offsetMs: 2_500 },
        ],
      };
      const clip = engine.saveLectureAudio(input);
      expect(clip.cues).toEqual([{ annotationId: note.id, offsetMs: 2_400 }]);
      expect(engine.saveLectureAudio(input)).toEqual(clip);
      expect(() => engine.saveLectureAudio({ ...input, id: randomUUID() })).toThrow(
        "already has a recording",
      );
      expect(engine.listMaterials()).toHaveLength(1);
      const restarted = new SqliteEngine(dir);
      try {
        expect(restarted.getLectureAudioPlayback(syntheticId, clip.id)).toEqual({
          ...clip,
          content: webmHeaderOnly,
        });
        expect(restarted.getLectureAudioStatus(syntheticId).generation).not.toBe(input.generation);
        expect(restarted.deleteLectureAudio(syntheticId, randomUUID())).toEqual({ deleted: false });
        expect(restarted.deleteLectureAudio(syntheticId, clip.id)).toEqual({ deleted: true });
        expect(restarted.listAnnotations({ materialId: syntheticId })).toHaveLength(2);
        expect(readdirSync(join(dir, "blobs", "lecture-audio"))).toEqual([]);
      } finally {
        restarted.close();
      }
    });
  });

  it("rejects malformed audio and old captures after a reset, even if the document ID is reused", () => {
    exercise((engine, dir) => {
      const input = draft(engine);
      expect(() => engine.saveLectureAudio({ ...input, content: "YQ==" })).toThrow(
        "not a supported WebM",
      );
      expect(() => engine.saveLectureAudio({ ...input, content: "??==" })).toThrow(
        "not a supported WebM",
      );
      const clip = engine.saveLectureAudio(input);
      expect(engine.getLectureAudioStatus(syntheticId).clip?.id).toBe(clip.id);
      engine.wipeAll();
      expect(existsSync(join(dir, "blobs", "lecture-audio"))).toBe(false);
      engine.upsertMaterial(material(syntheticId));
      expect(() => engine.saveLectureAudio(input)).toThrow("workspace changed");
      expect(engine.getLectureAudioStatus(syntheticId).clip).toBeNull();
    });
  });

  it("does not show clips in Sample Data, and deletes bytes with the active document", () => {
    exercise((engine, dir) => {
      const input = draft(engine);
      engine.saveLectureAudio(input);
      engine.loadDemo();
      expect(() => engine.getLectureAudioStatus(syntheticId)).toThrow("Sample Data");
      engine.clearDemo();
      expect(engine.getLectureAudioStatus(syntheticId).clip?.id).toEqual(input.id);
      expect(engine.deleteMaterial(syntheticId).deleted).toBe(true);
      expect(readdirSync(join(dir, "blobs", "lecture-audio"))).toEqual([]);
      expect(() => engine.getLectureAudioStatus(syntheticId)).toThrow(
        "no longer in the active workspace",
      );
    });
  });
});
