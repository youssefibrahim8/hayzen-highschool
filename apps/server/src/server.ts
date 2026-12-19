import { watchPdfIndexes } from "./materials/pdf-reindex.js";
import { Analytics } from "./analytics.js";
import type { AiService, BrightspaceBridge, SecretStore, SemesterStore } from "./interfaces.js";
import { createBrightspaceService } from "./brightspace/sync.js";
import { createGoogleClassroomAuth, resolveGoogleOAuthClient } from "./classroom/google-oauth.js";
import { createClassroomService } from "./classroom/service.js";
import { createDevFileSecretStore } from "./secrets/file-secret-store.js";
import { createSqliteSemesterStore } from "./store/sqlite-store.js";
import type { CompanionTlsConfig } from "./sync/companion-tls.js";
import { startRpcServer, type StartedRpcServer } from "./rpc/ws-server.js";
import { createNotificationScheduler, type DesktopNotifier } from "./notifications/scheduler.js";

export interface CreateServerOptions {
  readonly analyticsVersion?: string | undefined;
  readonly dataDir: string;
  readonly workerScriptPath?: string | undefined;
  readonly secrets?: SecretStore | undefined;
  readonly bridge?: BrightspaceBridge | null | undefined;
  readonly researchBrowser?: import("@hayzen/contracts").ResearchBrowser | undefined;
  readonly ai?: AiService | undefined;
  readonly openExternal?: ((url: string) => Promise<void>) | undefined;
  /** Google OAuth client for Classroom. Omitted → read from HAYZEN_GOOGLE_CLIENT_ID/SECRET; null → Classroom off. */
  readonly googleOAuthClient?:
    | { clientId: string; clientSecret?: string | undefined }
    | null
    | undefined;
  readonly port?: number | undefined;
  readonly token?: string | undefined;
  readonly allowedOrigins?: ReadonlyArray<string> | undefined;
  /** Bind address; loopback by default. */
  readonly host?: string | undefined;
  /** Start the companion-only LAN listener (`0.0.0.0`) on startup for iPad QR pairing. */
  readonly lanEnabled?: boolean | undefined;
  /** Preferred port for the LAN listener (defaults to 47821, falls back to ephemeral if busy). */
  readonly lanPort?: number | undefined;
  readonly companionTls?: CompanionTlsConfig | undefined;
  /** Desktop notifications (Electron main). Without one, nothing is scheduled. */
  readonly notifier?: DesktopNotifier | undefined;
  /** Built `apps/web` folder (holds `ipad.html`), served to paired tablets at `/ipad/`. */
  readonly companionAppDir?: string | undefined;
}

export interface HayzenServerInstance extends StartedRpcServer {
  readonly store: SemesterStore;
}

/**
 * Explicit dependency wiring — zero DI framework, zero Electron imports.
 * Desktop injects ElectronSafeStorage + ElectronBrightspaceBridge + compiled SQLite worker path.
 */
export async function createServer(options: CreateServerOptions): Promise<HayzenServerInstance> {
  const store = createSqliteSemesterStore({
    dataDir: options.dataDir,
    workerScriptPath: options.workerScriptPath,
  });
  const secrets = options.secrets ?? createDevFileSecretStore(options.dataDir);
  const bridge = options.bridge ?? null;
  const brightspace = createBrightspaceService({ store, bridge });
  // Fast (<2ms, 0 BrowserWindows) cookie check so stale "connected" rows from a prior app launch
  // immediately reflect `needs_reauth` instead of showing misleading green dots until the user clicks Sync.
  await brightspace.reconcileSessionState().catch(() => undefined);
  const classroom = createClassroomService({
    store,
    auth: createGoogleClassroomAuth({
      secrets,
      client:
        options.googleOAuthClient === undefined
          ? resolveGoogleOAuthClient()
          : options.googleOAuthClient,
      openBrowser: options.openExternal,
    }),
    emitProgress: brightspace.emitProgress,
  });

  const analytics = new Analytics(options.dataDir, options.analyticsVersion);
  if (analytics.available) {
    analytics.configure((await store.getSettings()).shareUsage);
  }

  let ai: AiService;
  if (options.ai) {
    ai = options.ai;
  } else {
    // Truly lazy proxy: ai-service.cjs + Vercel AI SDK stay completely unloaded until first AI call!
    let loaded: Promise<AiService> | null = null;
    const load = () => {
      loaded ??= import("./ai/index.js")
        .then(({ createAiService }) =>
          createAiService({
            analytics,
            store,
            secrets,
            researchBrowser: options.researchBrowser,
            ...(options.openExternal ? { openExternal: options.openExternal } : {}),
          }),
        )
        .catch((err) => {
          loaded = null;
          throw err;
        });
      return loaded;
    };
    let resolved: AiService | null = null;
    const ensure = async () => {
      resolved ??= await load();
      return resolved;
    };
    ai = {
      listProviders: async () => (await ensure()).listProviders(),
      saveProvider: async (input) => (await ensure()).saveProvider(input),
      testProvider: async (id) => (await ensure()).testProvider(id),
      removeProvider: async (id) => (await ensure()).removeProvider(id),
      chatGptStatus: async () => (await ensure()).chatGptStatus(),
      chatGptSignIn: async () => (await ensure()).chatGptSignIn(),
      chatGptSignOut: async () => (await ensure()).chatGptSignOut(),
      async *streamChat(input, signal, options) {
        const svc = await ensure();
        yield* svc.streamChat(input, signal, options);
      },
      cancelChat: (threadId) => resolved?.cancelChat(threadId) ?? false,
      close: () => resolved?.close?.(),
    };
  }

  const notifications = options.notifier
    ? createNotificationScheduler({ store, notifier: options.notifier, dataDir: options.dataDir })
    : undefined;

  const rpc = await startRpcServer({
    analytics,
    version: "2.0.0-alpha.3",
    dataDir: options.dataDir,
    store,
    secrets,
    brightspace,
    classroom,
    bridge,
    ai,
    port: options.port,
    token: options.token,
    allowedOrigins: options.allowedOrigins,
    host: options.host,
    lanEnabled: options.lanEnabled,
    lanPort: options.lanPort,
    companionTls: options.companionTls,
    companionAppDir: options.companionAppDir,
    notifications,
  });

  const stopPdfReindex = watchPdfIndexes(options.dataDir, store);
  return {
    ...rpc,
    store,
    async close() {
      analytics.close();
      ai.close?.();
      notifications?.close();
      await stopPdfReindex();
      await rpc.close();
      await store.close();
    },
  };
}
