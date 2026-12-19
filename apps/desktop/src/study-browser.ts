import { randomUUID } from "node:crypto";
import { session, WebContentsView, type BrowserWindow, type Session } from "electron";
import {
  BrowserCommandSchema,
  type BrowserState,
  type ResearchBrowser,
  type UniversityId,
} from "@hayzen/contracts";
import { getUniversity } from "@hayzen/core";
import { allowedPage, searchUrl } from "./research-policy.js";

interface Tab {
  id: string;
  view: WebContentsView;
  owner?: string;
  campus?: string;
  controlled: boolean;
  error: string;
  visible: boolean;
  onVisible?: () => void;
}

export function createStudyBrowser(
  window: () => BrowserWindow | null,
  universitySession: (id: UniversityId) => Promise<Session>,
) {
  const tabs = new Map<string, Tab>();
  const state = (tab: Tab): BrowserState => {
    const wc = tab.view.webContents;
    return {
      id: tab.id,
      title: wc.getTitle().slice(0, 120) || "Browser",
      url: wc.getURL(),
      loading: wc.isLoading(),
      agent: !!tab.owner,
      controlled: tab.controlled,
      ...(tab.error ? { error: tab.error } : {}),
    };
  };
  function notify(tab: Tab) {
    const win = window();
    if (win && !win.isDestroyed() && !tab.view.webContents.isDestroyed() && tabs.has(tab.id))
      win.webContents.send("hayzen:browserState", state(tab));
  }
  function close(tab: Tab) {
    tabs.delete(tab.id);
    tab.onVisible?.();
    const win = window();
    if (win && !win.isDestroyed()) win.contentView.removeChildView(tab.view);
    if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close();
  }
  function reset() {
    for (const tab of tabs.values()) close(tab);
  }
  const allowed = (tab: Tab, url: string) => allowedPage(url, !!tab.owner, tab.campus);
  async function navigate(tab: Tab, url: string) {
    if (!allowed(tab, url))
      throw new Error("This destination is unavailable in this browser profile.");
    tab.error = "";
    try {
      await tab.view.webContents.loadURL(url);
    } catch {
      if (tabs.has(tab.id) && !tab.view.webContents.isLoading())
        tab.error = "Could not load this page.";
    }
    notify(tab);
  }
  async function create(id: string, universityId?: UniversityId, owner?: string) {
    const win = window();
    if (!win || tabs.size >= 16) throw new Error("Close a browser tab before opening another.");
    const campus = universityId ? getUniversity(universityId).brightspaceOrigin : undefined;
    if (universityId && !campus) throw new Error("No embedded study browser for this LMS.");
    const ses = universityId
      ? await universitySession(universityId)
      : session.fromPartition(owner ? "research-" + id : "persist:hayzen-web");
    const prior = tabs.get(id);
    if (prior) return prior;
    if (win.isDestroyed()) throw new Error("Window closed.");
    if (!universityId) {
      ses.setPermissionRequestHandler((_wc, _permission, reply) => reply(false));
      ses.setPermissionCheckHandler(() => false);
      if (!ses.listenerCount("will-download"))
        ses.on("will-download", (event) => event.preventDefault());
    }
    const view = new WebContentsView({
      webPreferences: {
        session: ses,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
      },
    });
    const tab: Tab = {
      id,
      view,
      controlled: !!owner,
      visible: false,
      error: "",
      ...(owner ? { owner } : {}),
      ...(campus ? { campus: new URL(campus).origin } : {}),
    };
    tabs.set(id, tab);
    view.setVisible(false);
    win.contentView.addChildView(view);
    const wc = view.webContents;
    const guard = (event: Electron.Event, url: string) => {
      if (allowed(tab, url)) return;
      event.preventDefault();
      tab.error = tab.campus
        ? "Open this resource in Brightspace or sign in again."
        : "Navigation blocked in this profile.";
      notify(tab);
    };
    wc.on("will-navigate", guard);
    wc.on("will-redirect", (evt, url, _inPlace, main) => {
      if (main) guard(evt, url);
    });
    wc.setWindowOpenHandler(({ url }) => {
      if (allowed(tab, url)) void navigate(tab, url);
      return { action: "deny" };
    });
    wc.on("did-start-loading", () => notify(tab));
    wc.on("did-stop-loading", () => notify(tab));
    wc.on("did-navigate-in-page", () => notify(tab));
    wc.on("page-title-updated", () => notify(tab));
    wc.on("render-process-gone", () => {
      tab.error = "Page stopped. Reload to retry.";
      notify(tab);
    });
    return tab;
  }

  async function command(input: unknown) {
    const c = BrowserCommandSchema.parse(input);
    let tab = tabs.get(c.id);
    if (c.action === "create" && !tab) {
      if (!c.id.startsWith("browser:")) return;
      tab = await create(c.id, c.universityId);
      if (c.url)
        void navigate(tab, c.url).catch(() => {
          tab!.error = "Invalid address.";
          notify(tab!);
        });
    }
    if (!tab) return;
    const wc = tab.view.webContents;
    switch (c.action) {
      case "bounds": {
        const r = c.rect;
        const win = window();
        if (!r || !win) return;
        const scale = win.webContents.getZoomFactor();
        const { width, height } = win.getContentBounds();
        const x = Math.max(0, Math.round(r.x * scale)),
          y = Math.max(0, Math.round(r.y * scale));
        const w = Math.min(width - x, Math.round(r.width * scale));
        const h = Math.min(height - y, Math.round(r.height * scale));
        tab.visible = w > 0 && h > 0;
        if (tab.visible) tab.view.setBounds({ x, y, width: w, height: h });
        tab.view.setVisible(tab.visible);
        if (tab.visible) tab.onVisible?.();
        break;
      }
      case "hide":
        tab.visible = false;
        tab.view.setVisible(false);
        break;
      case "close":
        close(tab);
        return;
      case "share": {
        const excerpt: string = await wc.executeJavaScriptInIsolatedWorld(1001, [
          {
            code: "(window.getSelection()?.toString() || document.body.innerText).trim().slice(0,1000)",
          },
        ]);
        return { ...state(tab), excerpt };
      }
      case "back":
        wc.navigationHistory.goBack();
        break;
      case "forward":
        wc.navigationHistory.goForward();
        break;
      case "reload":
        wc.reload();
        break;
      case "navigate":
        if (c.url) await navigate(tab, c.url);
        break;
      case "take":
        tab.controlled = false;
        wc.stop();
        tab.onVisible?.();
        break;
      case "release":
        tab.controlled = !!tab.owner;
        break;
    }
    return state(tab);
  }

  const research: ResearchBrowser = async (thread, request, signal) => {
    if (signal.aborted) throw new Error("Stopped");
    const owned = [...tabs.values()].filter((t) => t.owner === thread);
    if (request.action === "tabs") return owned.map(state);
    // Taking control of any of this chat's tabs pauses the agent, including opening a fresh tab.
    if (owned.some((t) => !t.controlled))
      return {
        error: "The student has control of a research tab. Wait until control is returned.",
      };
    const url =
      request.action === "search" && request.text
        ? searchUrl(request.text, request.engine === "youtube", request.engine === "images")
        : request.url;
    const opening = ["search", "open", "navigate"].includes(request.action);
    if (opening && (!url || !allowedPage(url, true)))
      return {
        error:
          "Choose an official deferral guide, Wikimedia Commons, YouTube, DuckDuckGo, Wikipedia, Python docs, Khan Academy or MIT OpenCourseWare.",
      };
    const tab = request.tabId
      ? owned.find((t) => t.id === request.tabId)
      : opening && request.action !== "navigate"
        ? await create("research:" + randomUUID(), undefined, thread)
        : owned.at(-1);
    if (!tab?.controlled) return { error: "No available research tab or student has control." };
    const wc = tab.view.webContents;
    if (opening && url) {
      notify(tab);
      const stop = () => {
        if (!wc.isDestroyed()) wc.stop();
      };
      signal.addEventListener("abort", stop, { once: true });
      const timer = setTimeout(stop, 20000);
      try {
        await navigate(tab, url);
      } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", stop);
      }
    }
    if (
      opening &&
      !request.tabId &&
      !tab.visible &&
      tab.controlled &&
      !signal.aborted &&
      tabs.has(tab.id)
    ) {
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", finish);
          delete tab.onVisible;
          resolve();
        };
        const timer = setTimeout(finish, 2_000);
        signal.addEventListener("abort", finish, { once: true });
        tab.onVisible = finish;
      });
    }
    if (
      signal.aborted ||
      !tab.controlled ||
      !tab.visible ||
      wc.isDestroyed() ||
      !allowed(tab, wc.getURL())
    )
      return { error: "Research tab is hidden, unavailable or under student control." };
    if (request.action === "screenshot") {
      const shot = await wc.capturePage();
      return {
        tabId: tab.id,
        image:
          "data:image/jpeg;base64," + shot.resize({ width: 850 }).toJPEG(68).toString("base64"),
      };
    }
    const result = await wc.executeJavaScriptInIsolatedWorld(1001, [
      {
        code: `(() => {
      const action = ${JSON.stringify(request.action)};
      if (action === "images" || action === "focus_image") {
        const images = [...document.images].filter(im=>im.width>=90&&im.height>=70&&im.getClientRects().length).slice(0,40);
        const describe = (im,ref) => ({
          ref, caption:(im.closest("figure")?.querySelector("figcaption")?.innerText || im.alt || im.title || im.closest("a")?.title || "").slice(0,180),
          source:im.closest("a")?.href?.slice(0,500)
        });
        if(action==="images") return {images:images.map(describe)};
        const ref=${request.ref ?? -1};
        if(!images[ref])return {error:"Image unavailable. Refresh the image list."};
        images[ref].scrollIntoView({block:"center"});
        return describe(images[ref],ref);
      }
      const elements = [...document.querySelectorAll('a[href],input[type=search],input[name=search_query],input[name=q]')]
        .filter(e => e.getClientRects().length && (e.tagName === 'A' ? e.innerText.trim() : e.type !== 'password')).slice(0,100);
      const target = elements[${request.ref ?? -1}];
      if (action === "click") return { href: target?.tagName === "A" ? target.href : null };
      if (action === "type" && target?.tagName === "INPUT") {
        target.focus();
        target.value = ${JSON.stringify(request.text ?? "")};
        target.dispatchEvent(new Event("input", { bubbles: true }));
      }
      return { text: document.body.innerText.slice(0, 12000), links: elements.map((e, ref) =>
        ({ref, label:(e.innerText || e.placeholder || "Search").slice(0,120), url:e.href?.slice(0,500)})) };
    })()`,
      },
    ]);
    if (!tab.controlled || !tab.visible || wc.isDestroyed() || signal.aborted)
      return { error: "Stopped" };
    if (request.action === "click") {
      if (!result.href || !allowed(tab, result.href))
        return { error: "Choose an allowed public link." };
      await navigate(tab, result.href);
      return state(tab);
    }
    return { ...state(tab), ...result };
  };
  return { command, research, reset };
}
