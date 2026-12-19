import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  fstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  LectureAudioInfoSchema,
  type LectureAudioInfo,
  type LectureAudioSave,
  type MaterialId,
} from "@hayzen/contracts";
import { HayzenRpcError, LECTURE_AUDIO_MAX_BYTES } from "@hayzen/contracts/protocol";

// One small header and clip per document. An atomic rename commits them together, with no schema
// migration. This subdirectory is not resolvable by the generic material-blob HTTP path.
const MAX_HEADER_BYTES = 512 * 1024;
const PREFIX_BYTES = 4;
const EBML = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);

function clipPath(dataDir: string, materialId: MaterialId): string {
  const key = createHash("sha256").update(materialId).digest("hex");
  return join(dataDir, "blobs", "lecture-audio", key);
}

function readExactly(fd: number, length: number, position: number): Buffer {
  const buffer = Buffer.alloc(length);
  let total = 0;
  while (total < length) {
    const received = readSync(fd, buffer, total, length - total, position + total);
    if (received === 0) throw new Error("Truncated lecture audio");
    total += received;
  }
  return buffer;
}

function readClip(dataDir: string, materialId: MaterialId, id?: string) {
  let fd: number;
  try {
    fd = openSync(clipPath(dataDir, materialId), "r");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error("Not a clip file");
    const length = readExactly(fd, PREFIX_BYTES, 0).readUInt32BE();
    if (length < 1 || length > MAX_HEADER_BYTES) throw new Error("Invalid clip metadata size");
    const clip = LectureAudioInfoSchema.parse(
      JSON.parse(readExactly(fd, length, PREFIX_BYTES).toString("utf8")),
    );
    if (stat.size !== PREFIX_BYTES + length + clip.byteSize) throw new Error("Invalid clip size");
    const content =
      id === clip.id
        ? readExactly(fd, clip.byteSize, PREFIX_BYTES + length).toString("base64")
        : undefined;
    return { clip, content };
  } catch {
    throw new HayzenRpcError("Unavailable", "This lecture recording is damaged or missing audio.");
  } finally {
    closeSync(fd);
  }
}

export function readLectureAudioInfo(dataDir: string, materialId: MaterialId) {
  return readClip(dataDir, materialId)?.clip ?? null;
}

export function readLectureAudioPlayback(dataDir: string, materialId: MaterialId, id: string) {
  const result = readClip(dataDir, materialId, id);
  if (!result?.content)
    throw new HayzenRpcError("NotFound", "This lecture recording no longer exists.");
  return { ...result.clip, content: result.content };
}

export function removeMaterialLectureAudio(dataDir: string, materialId: MaterialId): void {
  rmSync(clipPath(dataDir, materialId), { force: true });
}

export function removeLectureAudio(dataDir: string, materialId: MaterialId, id: string): boolean {
  if (readLectureAudioInfo(dataDir, materialId)?.id !== id) return false;
  removeMaterialLectureAudio(dataDir, materialId);
  return true;
}

export function writeLectureAudio(dataDir: string, input: LectureAudioSave): LectureAudioInfo {
  const existing = readLectureAudioInfo(dataDir, input.materialId);
  // A lost reply/retry shouldn't create another clip or overwrite any recording.
  if (existing?.id === input.id) return existing;
  if (existing) throw new HayzenRpcError("Conflict", "This document already has a recording.");
  const bytes = Buffer.from(input.content, "base64");
  if (
    bytes.length > LECTURE_AUDIO_MAX_BYTES ||
    bytes.toString("base64") !== input.content ||
    !bytes.subarray(0, EBML.length).equals(EBML)
  ) {
    throw new HayzenRpcError("Invalid", "This clip is not a supported WebM recording.");
  }
  const clip = LectureAudioInfoSchema.parse({
    id: input.id,
    recordedAt: new Date().toISOString(),
    durationMs: input.durationMs,
    byteSize: bytes.length,
    cues: input.cues,
  });
  const file = clipPath(dataDir, input.materialId);
  const tmp = `${file}.${randomUUID()}.tmp`;
  const header = Buffer.from(JSON.stringify(clip));
  if (header.length > MAX_HEADER_BYTES) throw new HayzenRpcError("Invalid", "Too many timestamps.");
  const prefix = Buffer.alloc(PREFIX_BYTES);
  prefix.writeUInt32BE(header.length);
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const fd = openSync(tmp, "wx", 0o600);
    try {
      writeFileSync(fd, prefix);
      writeFileSync(fd, header);
      writeFileSync(fd, bytes);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, file);
  } catch {
    rmSync(tmp, { force: true });
    throw new HayzenRpcError(
      "Unavailable",
      "The local recording could not be saved. Check disk space.",
    );
  }
  return clip;
}
