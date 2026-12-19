import { createCipheriv, createDecipheriv, randomBytes, scrypt } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdtemp, open, rm } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import {
  AcademicSnapshotSchema,
  hashSnapshot,
  inventory,
  MAX_ARCHIVED_TERMS,
  projectAcademicSnapshot,
  type AcademicInventory,
  type AcademicSnapshot,
} from "./academic-snapshot.js";

const MAGIC = Buffer.from("HAYZBKUP", "ascii");
const VERSION = 1;
const SCRYPT_AES_GCM = 1;
const SALT_LEN = 16;
const NONCE_LEN = 12;
const TAG_LEN = 16;
const SALT_OFFSET = MAGIC.length + 2;
const NONCE_OFFSET = SALT_OFFSET + SALT_LEN;
const LENGTH_OFFSET = NONCE_OFFSET + NONCE_LEN;
const HEADER_LEN = LENGTH_OFFSET + 4;
export const MAX_BACKUP_PAYLOAD_BYTES = 8 * 1024 * 1024;
export const MAX_EXPORT_BYTES = 12 * 1024 * 1024;
export const MAX_PASSPHRASE_BYTES = 512;
// Fixed suite parameters; an untrusted archive cannot choose the algorithm or work factor.
const SCRYPT_PARAMS = { N: 2 ** 17, r: 8, p: 1, maxmem: 192 * 1024 * 1024 };
const UTF8 = new TextDecoder("utf-8", { fatal: true });
const Manifest = z.strictObject({
  version: z.literal(VERSION),
  kind: z.literal("academic-snapshots"),
  createdAt: z.iso.datetime(),
  sections: z
    .array(
      z.strictObject({
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
        snapshot: AcademicSnapshotSchema,
      }),
    )
    .min(1)
    .max(MAX_ARCHIVED_TERMS + 1),
});

type Manifest = z.infer<typeof Manifest>;
const ERROR_MSG = {
  invalid_input: "The selected JSON is not a supported academic export.",
  passphrase_mismatch: "The passphrases did not match. No backup was written.",
  invalid_passphrase: "Use a passphrase of at least 12 characters and at most 512 UTF-8 bytes.",
  unsupported: "This is not a supported Hayzen academic backup format.",
  unreadable: "Could not authenticate the backup. The passphrase may be wrong or the file damaged.",
  invalid_inventory:
    "The authenticated backup does not match the expected academic snapshot format.",
  too_large: "The selected input exceeds the academic backup size limit.",
  file_type: "Choose an existing regular local file or a new .hayzen-backup output destination.",
  already_exists: "That output file already exists; no existing files were changed.",
  write_failed:
    "Could not create a new backup in the selected directory. Use a local filesystem that supports hard links.",
  cancelled: "Academic backup operation cancelled.",
} as const;

export class AcademicBackupError extends Error {
  constructor(readonly code: keyof typeof ERROR_MSG) {
    super(ERROR_MSG[code]);
    this.name = "AcademicBackupError";
  }
}

export interface AcademicBackupReport {
  readonly version: 1;
  readonly kind: "academic-snapshots";
  readonly createdAt: string;
  readonly terms: readonly AcademicInventory[];
  readonly comparison?: {
    readonly selected: AcademicInventory;
    readonly matchingTerm: "same-counts" | "different-counts" | "not-present" | "ambiguous";
  };
}

function checkAbort(signal?: AbortSignal) {
  if (signal?.aborted) throw new AcademicBackupError("cancelled");
}

function pathCode(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}

function ensurePassphrase(value: string) {
  if (
    value.length > MAX_PASSPHRASE_BYTES ||
    Buffer.byteLength(value) > MAX_PASSPHRASE_BYTES ||
    [...value].length < 12
  ) {
    throw new AcademicBackupError("invalid_passphrase");
  }
}

function deriveKey(passphrase: string, salt: Buffer): Promise<Buffer> {
  const password = Buffer.from(passphrase, "utf8");
  return new Promise((accept, reject) => {
    scrypt(password, salt, 32, SCRYPT_PARAMS, (error, key) => {
      password.fill(0);
      if (error) reject(error);
      else accept(key);
    });
  });
}

async function readBoundedFile(path: string, limit: number, signal?: AbortSignal) {
  checkAbort(signal);
  if (!isAbsolute(path)) throw new AcademicBackupError("file_type");
  try {
    const original = await lstat(path);
    if (!original.isFile()) throw new AcademicBackupError("file_type");
    const guard = process.platform === "win32" ? 0 : constants.O_NONBLOCK | constants.O_NOFOLLOW;
    const handle = await open(path, constants.O_RDONLY | guard);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.ino !== original.ino || info.dev !== original.dev)
        throw new AcademicBackupError("file_type");
      if (info.size > limit) throw new AcademicBackupError("too_large");
      const data = Buffer.alloc(info.size + 1);
      let count = 0;
      try {
        while (count < data.length) {
          checkAbort(signal);
          const chunk = await handle.read(data, count, data.length - count, count);
          if (chunk.bytesRead === 0) break;
          count += chunk.bytesRead;
        }
        if (count !== info.size) throw new AcademicBackupError("unreadable");
        return data.subarray(0, count);
      } catch (error) {
        data.fill(0);
        throw error;
      }
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error instanceof AcademicBackupError) throw error;
    throw new AcademicBackupError("file_type");
  }
}

export async function readAcademicExport(
  path: string,
  signal?: AbortSignal,
): Promise<AcademicSnapshot> {
  const contents = await readBoundedFile(path, MAX_EXPORT_BYTES, signal);
  try {
    checkAbort(signal);
    const parsed = projectAcademicSnapshot(JSON.parse(UTF8.decode(contents)));
    if (!parsed.success) throw new AcademicBackupError("invalid_input");
    return parsed.data;
  } catch (error) {
    if (error instanceof AcademicBackupError) throw error;
    throw new AcademicBackupError("invalid_input");
  } finally {
    contents.fill(0);
  }
}

function termOrder(a: AcademicSnapshot, b: AcademicSnapshot): number {
  const aKey = a.archivedTermId ?? "";
  const bKey = b.archivedTermId ?? "";
  return aKey < bKey ? -1 : aKey > bKey ? 1 : 0;
}

function validTermOrder(terms: readonly AcademicSnapshot[]): boolean {
  if (terms[0]?.archivedTermId || !terms[0]) return false;
  const origin = terms[0].origin;
  return terms
    .slice(1)
    .every(
      (term, index) =>
        Boolean(term.archivedTermId) &&
        term.origin === origin &&
        termOrder(terms[index]!, term) < 0,
    );
}

function report(manifest: Manifest, comparison?: AcademicSnapshot): AcademicBackupReport {
  const terms = manifest.sections.map(({ snapshot }) => inventory(snapshot));
  const summary = {
    version: manifest.version,
    kind: manifest.kind,
    createdAt: manifest.createdAt,
    terms,
  } as const;
  if (!comparison) return summary;
  const selected = inventory(comparison);
  const matches = terms.filter(
    (term) =>
      term.origin === selected.origin &&
      term.universityId === selected.universityId &&
      term.termLabel === selected.termLabel,
  );
  return {
    ...summary,
    comparison: {
      selected,
      matchingTerm:
        matches.length > 1
          ? "ambiguous"
          : matches[0]
            ? JSON.stringify(matches[0].records) === JSON.stringify(selected.records)
              ? "same-counts"
              : "different-counts"
            : "not-present",
    },
  };
}

export async function writeAcademicBackup(
  destination: string,
  input: {
    readonly passphrase: string;
    readonly active: AcademicSnapshot;
    readonly archived?: readonly AcademicSnapshot[];
  },
  signal?: AbortSignal,
): Promise<AcademicBackupReport> {
  checkAbort(signal);
  if (!isAbsolute(destination) || !destination.endsWith(".hayzen-backup"))
    throw new AcademicBackupError("file_type");
  ensurePassphrase(input.passphrase);
  if ((input.archived?.length ?? 0) > MAX_ARCHIVED_TERMS)
    throw new AcademicBackupError("too_large");
  const snapshots: AcademicSnapshot[] = [];
  let projectedBytes = 0;
  for (const snapshot of [input.active, ...(input.archived ?? [])]) {
    // Reproject even typed callers: historical per-provider data must not bleed into an archive.
    const parsed = AcademicSnapshotSchema.safeParse(snapshot);
    if (!parsed.success) throw new AcademicBackupError("invalid_input");
    projectedBytes += Buffer.byteLength(JSON.stringify(parsed.data));
    if (projectedBytes > MAX_BACKUP_PAYLOAD_BYTES) throw new AcademicBackupError("too_large");
    snapshots.push(parsed.data);
  }
  if (snapshots[0]?.archivedTermId) throw new AcademicBackupError("invalid_input");
  snapshots.sort(termOrder);
  if (!validTermOrder(snapshots)) throw new AcademicBackupError("invalid_input");
  const manifest: Manifest = {
    version: VERSION,
    kind: "academic-snapshots",
    createdAt: new Date().toISOString(),
    sections: snapshots.map((snapshot) => ({ sha256: hashSnapshot(snapshot), snapshot })),
  };
  const plaintext = Buffer.from(JSON.stringify(manifest), "utf8");
  let key: Buffer | undefined;
  let temporary: string | undefined;
  try {
    if (plaintext.length > MAX_BACKUP_PAYLOAD_BYTES) throw new AcademicBackupError("too_large");
    const header = Buffer.alloc(HEADER_LEN);
    MAGIC.copy(header);
    header[MAGIC.length] = VERSION;
    header[MAGIC.length + 1] = SCRYPT_AES_GCM;
    randomBytes(SALT_LEN).copy(header, SALT_OFFSET);
    randomBytes(NONCE_LEN).copy(header, NONCE_OFFSET);
    header.writeUInt32BE(plaintext.length, LENGTH_OFFSET);
    key = await deriveKey(input.passphrase, header.subarray(SALT_OFFSET, NONCE_OFFSET));
    checkAbort(signal);
    const cipher = createCipheriv(
      "aes-256-gcm",
      key,
      header.subarray(NONCE_OFFSET, LENGTH_OFFSET),
      { authTagLength: TAG_LEN },
    );
    cipher.setAAD(header);
    const bytes = Buffer.concat([
      header,
      cipher.update(plaintext),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
    const output = resolve(destination);
    temporary = await mkdtemp(join(dirname(output), ".hayzen-backup-"));
    const candidate = join(temporary, "encrypted");
    const handle = await open(candidate, "wx", 0o600);
    try {
      await handle.writeFile(bytes, signal ? { signal } : undefined);
      await handle.sync();
    } finally {
      await handle.close();
    }
    checkAbort(signal);
    // Atomically publish a new local file without ever overwriting an existing path.
    await link(candidate, output);
    return report(manifest);
  } catch (error) {
    if (error instanceof AcademicBackupError) throw error;
    checkAbort(signal);
    throw new AcademicBackupError(pathCode(error) === "EEXIST" ? "already_exists" : "write_failed");
  } finally {
    key?.fill(0);
    plaintext.fill(0);
    if (temporary) await rm(temporary, { recursive: true, force: true, maxRetries: 3 });
  }
}

/** Authenticate and inventory without opening a database or creating a decrypted file. */
export async function previewAcademicBackup(
  source: string,
  passphrase: string,
  options: { readonly comparison?: AcademicSnapshot; readonly signal?: AbortSignal } = {},
): Promise<AcademicBackupReport> {
  const { comparison, signal } = options;
  checkAbort(signal);
  ensurePassphrase(passphrase);
  const bytes = await readBoundedFile(
    source,
    MAX_BACKUP_PAYLOAD_BYTES + HEADER_LEN + TAG_LEN,
    signal,
  );
  if (
    bytes.length < HEADER_LEN + TAG_LEN ||
    !bytes.subarray(0, MAGIC.length).equals(MAGIC) ||
    bytes[MAGIC.length] !== VERSION ||
    bytes[MAGIC.length + 1] !== SCRYPT_AES_GCM
  ) {
    throw new AcademicBackupError("unsupported");
  }
  const size = bytes.readUInt32BE(LENGTH_OFFSET);
  if (size > MAX_BACKUP_PAYLOAD_BYTES) throw new AcademicBackupError("too_large");
  if (!size || size !== bytes.length - HEADER_LEN - TAG_LEN)
    throw new AcademicBackupError("unreadable");
  const key = await deriveKey(passphrase, bytes.subarray(SALT_OFFSET, NONCE_OFFSET));
  let unverified: Buffer | undefined;
  let remainder: Buffer | undefined;
  try {
    checkAbort(signal);
    try {
      const decipher = createDecipheriv(
        "aes-256-gcm",
        key,
        bytes.subarray(NONCE_OFFSET, LENGTH_OFFSET),
        { authTagLength: TAG_LEN },
      );
      decipher.setAAD(bytes.subarray(0, HEADER_LEN));
      decipher.setAuthTag(bytes.subarray(bytes.length - TAG_LEN));
      unverified = decipher.update(bytes.subarray(HEADER_LEN, bytes.length - TAG_LEN));
      remainder = decipher.final();
    } catch {
      throw new AcademicBackupError("unreadable");
    }
    checkAbort(signal);
    try {
      // GCM emits plaintext before final(); do not inspect any bytes until final authenticated them.
      const raw = UTF8.decode(unverified) + UTF8.decode(remainder);
      const data = Manifest.safeParse(JSON.parse(raw));
      if (
        !data.success ||
        raw !== JSON.stringify(data.data) ||
        !validTermOrder(data.data.sections.map(({ snapshot }) => snapshot)) ||
        data.data.sections.some(({ sha256, snapshot }) => sha256 !== hashSnapshot(snapshot))
      ) {
        throw new AcademicBackupError("invalid_inventory");
      }
      return report(data.data, comparison);
    } catch {
      throw new AcademicBackupError("invalid_inventory");
    }
  } finally {
    key.fill(0);
    unverified?.fill(0);
    remainder?.fill(0);
  }
}
