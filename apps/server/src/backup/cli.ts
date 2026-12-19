import { resolve } from "node:path";
import { argv, stdin, stdout, stderr } from "node:process";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { parseArgs } from "node:util";
import {
  AcademicBackupError,
  MAX_BACKUP_PAYLOAD_BYTES,
  MAX_PASSPHRASE_BYTES,
  previewAcademicBackup,
  readAcademicExport,
  writeAcademicBackup,
} from "./academic-backup.js";
import { MAX_ARCHIVED_TERMS, type AcademicSnapshot } from "./academic-snapshot.js";

const USAGE = `Hayzen academic snapshots (local inventory; no restore yet)
  pnpm --filter @hayzen/server backup create --input /path/export.json --output /path/copy.hayzen-backup [--archive /path/term.json]
  pnpm --filter @hayzen/server backup preview --input /path/copy.hayzen-backup [--compare /path/export.json]

Choose each input file and output explicitly. No credentials are accepted in arguments.
Passphrase entry is hidden in an interactive terminal; a noninteractive process reads one line from private stdin.
`;

function writeError(message: string): void {
  stderr.write(`${message}\n`);
}

async function readPrivatePassphrase(
  controller: AbortController,
  prompt = "Backup passphrase (hidden): ",
): Promise<string> {
  if (controller.signal.aborted) throw new AcademicBackupError("cancelled");
  if (stdin.isTTY) {
    // Passing a deliberately silent terminal output keeps readline's raw input handling without echo.
    const muted = new Writable({
      write(_chunk, _encoding, done) {
        done();
      },
    });
    const reader = createInterface({ input: stdin, output: muted, terminal: true, historySize: 0 });
    const stop = () => controller.abort();
    reader.once("SIGINT", stop);
    try {
      stderr.write(prompt);
      return await reader.question("", { signal: controller.signal });
    } finally {
      reader.close();
      muted.destroy();
      stderr.write("\n");
    }
  }
  const password = Buffer.alloc(MAX_PASSPHRASE_BYTES + 1);
  let length = 0;
  const stop = () => stdin.destroy();
  controller.signal.addEventListener("abort", stop, { once: true });
  try {
    // Do not buffer rest of stdin or pass it to readline on a nonterminal input.
    for await (const source of stdin) {
      if (controller.signal.aborted) throw new AcademicBackupError("cancelled");
      const bytes = Buffer.isBuffer(source) ? source : Buffer.from(source);
      const newline = bytes.indexOf(10);
      const size = newline < 0 ? bytes.length : newline;
      if (length + size > password.length) throw new AcademicBackupError("invalid_passphrase");
      bytes.copy(password, length, 0, size);
      length += size;
      if (newline >= 0) {
        if (length > 0 && password[length - 1] === 13) length -= 1;
        break;
      }
    }
    if (controller.signal.aborted) throw new AcademicBackupError("cancelled");
    try {
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        password.subarray(0, length),
      );
    } catch {
      throw new AcademicBackupError("invalid_passphrase");
    }
  } finally {
    controller.signal.removeEventListener("abort", stop);
    password.fill(0);
  }
}

async function run(args: readonly string[], controller: AbortController) {
  if (args.length === 0 || (args.length === 1 && ["--help", "-h"].includes(args[0] ?? ""))) {
    stdout.write(USAGE);
    return 0;
  }
  let parsed;
  try {
    parsed = parseArgs({
      args: [...args],
      allowPositionals: true,
      options: {
        input: { type: "string" },
        output: { type: "string" },
        archive: { type: "string", multiple: true },
        compare: { type: "string" },
      },
    });
  } catch {
    writeError("Unrecognized backup options. Use --help.");
    return 2;
  }
  const { values, positionals } = parsed;
  const command = positionals[0];
  if (
    positionals.length !== 1 ||
    !values.input ||
    (command === "create"
      ? !values.output || values.compare !== undefined
      : command !== "preview" || values.output !== undefined || values.archive !== undefined)
  ) {
    writeError(
      "Choose explicit input and output options for create, or only input and optional comparison for preview. Use --help.",
    );
    return 2;
  }
  const signal = controller.signal;
  const localPath = (path: string) => resolve(process.env.INIT_CWD ?? process.cwd(), path);
  const input = localPath(values.input);
  if (command === "create" && values.output) {
    const archivePaths = values.archive ?? [];
    if (archivePaths.length > MAX_ARCHIVED_TERMS) throw new AcademicBackupError("too_large");
    const active = await readAcademicExport(input, signal);
    const archived: AcademicSnapshot[] = [];
    let projectedBytes = Buffer.byteLength(JSON.stringify(active));
    for (const path of archivePaths) {
      const snapshot = await readAcademicExport(localPath(path), signal);
      projectedBytes += Buffer.byteLength(JSON.stringify(snapshot));
      if (projectedBytes > MAX_BACKUP_PAYLOAD_BYTES) throw new AcademicBackupError("too_large");
      archived.push(snapshot);
    }
    const passphrase = await readPrivatePassphrase(controller);
    if (
      stdin.isTTY &&
      (await readPrivatePassphrase(controller, "Confirm passphrase (hidden): ")) !== passphrase
    ) {
      throw new AcademicBackupError("passphrase_mismatch");
    }
    const report = await writeAcademicBackup(
      localPath(values.output),
      { active, archived, passphrase },
      signal,
    );
    stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    const comparison = values.compare
      ? await readAcademicExport(localPath(values.compare), signal)
      : undefined;
    const passphrase = await readPrivatePassphrase(controller);
    const report = await previewAcademicBackup(input, passphrase, {
      signal,
      ...(comparison ? { comparison } : {}),
    });
    stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  }
  return 0;
}

const controller = new AbortController();
const cancel = () => controller.abort();
process.once("SIGINT", cancel);
try {
  process.exitCode = await run(argv.slice(2), controller);
} catch (error) {
  if (controller.signal.aborted) {
    process.exitCode = 130;
    writeError("Academic backup operation cancelled.");
  } else {
    process.exitCode = 1;
    writeError(
      error instanceof AcademicBackupError
        ? error.message
        : "Academic backup could not be completed.",
    );
  }
} finally {
  process.off("SIGINT", cancel);
}
