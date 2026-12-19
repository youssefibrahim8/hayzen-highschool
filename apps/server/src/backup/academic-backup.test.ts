import { spawn } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, stat, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createDemoSemester } from "@hayzen/core/demo";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  MAX_EXPORT_BYTES,
  previewAcademicBackup,
  readAcademicExport,
  writeAcademicBackup,
} from "./academic-backup.js";
import { projectAcademicSnapshot, type AcademicSnapshot } from "./academic-snapshot.js";

const passphrase = "synthetic test passphrase only";
const retiredMarker = "fictional retired account marker";
const synthetic = {
  origin: "real",
  universityId: "synthetic-campus",
  termLabel: "Winter 2027",
  courses: [
    {
      id: "course_fixture",
      code: "SYN 101",
      name: "Synthetic seminar",
      term: "Winter 2027",
      email: retiredMarker,
      providerKey: retiredMarker,
    },
  ],
  assessments: [
    {
      id: "asmt_fixture",
      courseId: "course_fixture",
      title: "Fictional assignment",
      kind: "Assignment",
      state: "graded",
      score: 84,
      weight: 10,
      url: "https://example.invalid/source",
      notes: retiredMarker,
      feedback: retiredMarker,
    },
  ],
  meetings: [
    {
      id: "meeting_fixture",
      courseId: "course_fixture",
      kind: "Seminar",
      day: "Tue",
      startTime: "13:00",
      endTime: "14:00",
      location: retiredMarker,
    },
  ],
  exams: [],
  transcript: [],
  tasks: [],
  degreeAudit: {
    credits: 99,
    requirements: [
      { title: "Synthetic credit requirement", status: "in_progress", summary: retiredMarker },
    ],
    sourceId: retiredMarker,
  },
  sources: [{ url: "https://example.invalid/source" }],
  connections: [{ provider: retiredMarker }],
};
let dir: string;
let output: string;
let input: string;
let active: AcademicSnapshot;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "hayzen-archive-fixture-"));
  input = join(dir, "selected-export.json");
  output = join(dir, "selected-copy.hayzen-backup");
  await writeFile(
    input,
    JSON.stringify({
      semester: synthetic,
      settings: { retiredCredential: retiredMarker },
      secrets: [retiredMarker],
    }),
  );
  active = await readAcademicExport(input);
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function cli(args: readonly string[], syntheticStdin: string) {
  return new Promise<{ status: number | null; out: string; err: string }>((accept, reject) => {
    const child = spawn(process.execPath, [
      "--import",
      "tsx",
      fileURLToPath(new URL("./cli.ts", import.meta.url)),
      ...args,
    ]);
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk: Buffer) => {
      out += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      err += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (status) => accept({ status, out, err }));
    child.stdin.end(syntheticStdin);
  });
}

// Independent decoder for the v1 test fixture so we can inspect what is encrypted, not only what preview exposes.
function testParts(bytes: Buffer) {
  const header = bytes.subarray(0, 42);
  const salt = header.subarray(10, 26);
  const nonce = header.subarray(26, 38);
  const tag = bytes.subarray(bytes.length - 16);
  const key = scryptSync(passphrase, salt, 32, {
    N: 2 ** 17,
    r: 8,
    p: 1,
    maxmem: 192 * 1024 * 1024,
  });
  const decipher = createDecipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
  decipher.setAAD(header);
  decipher.setAuthTag(tag);
  const payload = Buffer.concat([
    decipher.update(bytes.subarray(42, bytes.length - 16)),
    decipher.final(),
  ]);
  return { key, payload, header };
}

describe("academic backup projection and preview", () => {
  it("accepts the real Export JSON shape populated only with Hayzen’s bundled demo records", () => {
    const semester = createDemoSemester(new Date("2026-12-17T20:08:00Z"));
    const source = projectAcademicSnapshot({
      exportedAt: "2026-12-17T20:08:00Z",
      semester,
      settings: {},
    });
    expect(source.success).toBe(true);
    if (!source.success) return;
    expect(source.data.origin).toBe("demo");
    expect(source.data.courses).toHaveLength(semester.courses.length);
    expect(source.data.assessments).toHaveLength(semester.assessments.length);
    expect(source.data.meetings).toHaveLength(semester.meetings.length);
    expect(source.data.transcript).toHaveLength(semester.transcript.length);
    expect(source.data).not.toHaveProperty("sources");
    expect(source.data).not.toHaveProperty("connections");
  });
  it("round-trips selected active and archived records but excludes retired configuration, source URLs, and embedded metadata", async () => {
    const archived = {
      ...active,
      termLabel: "Fall 2026",
      archivedTermId: "9f59bf4c-4a94-49d4-8501-1ff6ec6747c4",
    };
    const created = await writeAcademicBackup(output, { active, archived: [archived], passphrase });
    expect(created.terms).toEqual([
      expect.objectContaining({
        scope: "active",
        termLabel: "Winter 2027",
        records: expect.objectContaining({ courses: 1, assessments: 1, degreeRequirements: 1 }),
      }),
      expect.objectContaining({ scope: "archived", termLabel: "Fall 2026" }),
    ]);
    const fileInfo = await stat(output);
    if (process.platform !== "win32") expect(fileInfo.mode & 0o777).toBe(0o600);
    const content = await readFile(output);
    expect(content.includes(synthetic.courses[0]!.name)).toBe(false);
    expect(content.includes(synthetic.termLabel)).toBe(false);
    const { key, payload } = testParts(content);
    expect(key).toHaveLength(32);
    key.fill(0);
    const plain = payload.toString("utf8");
    expect(plain).not.toContain(retiredMarker);
    expect(plain).not.toContain("example.invalid");
    expect(plain).not.toMatch(/"(?:settings|sourceId|secrets|url)"/);
    expect(JSON.parse(plain).sections[0].snapshot.assessments[0].score).toBe(84);
    expect(await previewAcademicBackup(output, passphrase)).toEqual(created);
    const comparison = await previewAcademicBackup(output, passphrase, {
      comparison: {
        ...active,
        tasks: [
          {
            id: "task_fixture",
            title: "Fictional follow-up",
            done: false,
            createdAt: "2027-01-10T10:00:00Z",
          },
        ],
      },
    });
    expect(comparison.comparison?.matchingTerm).toBe("different-counts");
    expect((await stat(output)).mtimeMs).toBe(fileInfo.mtimeMs);
    expect(await readFile(output)).toEqual(content);
    expect(await readdir(dir)).toHaveLength(2);
  }, 20_000);

  it("rejects a wrong password and altered authenticated header or ciphertext without revealing any inventory", async () => {
    await writeAcademicBackup(output, { active, passphrase });
    await expect(previewAcademicBackup(output, "wrong synthetic passphrase")).rejects.toMatchObject(
      { code: "unreadable" },
    );
    const original = await readFile(output);
    for (const offset of [11, 27, 44, original.length - 1]) {
      const changed = Buffer.from(original);
      changed[offset] = changed[offset]! ^ 1;
      await writeFile(output, changed);
      await expect(previewAcademicBackup(output, passphrase)).rejects.toMatchObject({
        code: "unreadable",
      });
    }
    const unsupported = Buffer.from(original);
    unsupported[8] = 99;
    await writeFile(output, unsupported);
    await expect(previewAcademicBackup(output, passphrase)).rejects.toMatchObject({
      code: "unsupported",
    });
    await writeFile(output, original.subarray(0, original.length - 4));
    await expect(previewAcademicBackup(output, passphrase)).rejects.toMatchObject({
      code: "unreadable",
    });
  }, 20_000);

  it("validates the SHA-256 inventory independently of the authenticated container", async () => {
    await writeAcademicBackup(output, { active, passphrase });
    const { key, payload, header } = testParts(await readFile(output));
    const nonce = randomBytes(12);
    nonce.copy(header, 26);
    const manifest = JSON.parse(payload.toString("utf8"));
    manifest.sections[0].sha256 = "0".repeat(64);
    const altered = Buffer.from(JSON.stringify(manifest));
    const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
    cipher.setAAD(header);
    await writeFile(
      output,
      Buffer.concat([header, cipher.update(altered), cipher.final(), cipher.getAuthTag()]),
    );
    key.fill(0);
    await expect(previewAcademicBackup(output, passphrase)).rejects.toMatchObject({
      code: "invalid_inventory",
    });
  }, 20_000);

  it("never overwrites a previous backup and cleans temporary files after failure or cancellation", async () => {
    await writeAcademicBackup(output, { active, passphrase });
    const original = await readFile(output);
    await expect(writeAcademicBackup(output, { active, passphrase })).rejects.toMatchObject({
      code: "already_exists",
    });
    expect(await readFile(output)).toEqual(original);
    const cancelled = join(dir, "cancelled.hayzen-backup");
    const controller = new AbortController();
    const work = writeAcademicBackup(cancelled, { active, passphrase }, controller.signal);
    controller.abort();
    await expect(work).rejects.toMatchObject({ code: "cancelled" });
    await expect(
      previewAcademicBackup(output, passphrase, { signal: controller.signal }),
    ).rejects.toMatchObject({ code: "cancelled" });
    expect((await readdir(dir)).sort()).toEqual([
      "selected-copy.hayzen-backup",
      "selected-export.json",
    ]);
  }, 20_000);

  it("rejects mismatched origins and duplicated archived terms, invalid or oversized source files, and weak inputs", async () => {
    const archive = { ...active, archivedTermId: "9f59bf4c-4a94-49d4-8501-1ff6ec6747c4" };
    await expect(
      writeAcademicBackup(output, { active, archived: [archive, archive], passphrase }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await expect(
      writeAcademicBackup(output, {
        active,
        archived: [{ ...archive, origin: "demo" }],
        passphrase,
      }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await expect(
      writeAcademicBackup(output, { active, passphrase: "short" }),
    ).rejects.toMatchObject({ code: "invalid_passphrase" });
    await expect(readAcademicExport(dir)).rejects.toMatchObject({ code: "file_type" });
    await truncate(input, MAX_EXPORT_BYTES + 1);
    await expect(readAcademicExport(input)).rejects.toMatchObject({ code: "too_large" });
    expect(projectAcademicSnapshot({ unrelated: true }).success).toBe(false);
    expect(await readdir(dir)).toEqual(["selected-export.json"]);
  });

  it("uses stdin for the CLI, reports only counts, and preview creates no output file", async () => {
    const create = await cli(["create", "--input", input, "--output", output], `${passphrase}\n`);
    expect(create.status).toBe(0);
    expect(create.err).toBe("");
    expect(create.out).not.toContain(passphrase);
    expect(create.out).not.toContain(retiredMarker);
    expect(create.out).not.toContain(synthetic.courses[0]!.name);
    const preview = await cli(
      ["preview", "--input", output, "--compare", input],
      `${passphrase}\n`,
    );
    expect(preview.status).toBe(0);
    expect(preview.err).toBe("");
    expect(JSON.parse(preview.out).comparison.matchingTerm).toBe("same-counts");
    const refused = await cli(
      ["preview", "--input", output, "--output", join(dir, "should-not-exist")],
      `${passphrase}\n`,
    );
    expect(refused.status).toBe(2);
    expect(refused.out).toBe("");
    expect((await readdir(dir)).sort()).toEqual([
      "selected-copy.hayzen-backup",
      "selected-export.json",
    ]);
  }, 25_000);
});
