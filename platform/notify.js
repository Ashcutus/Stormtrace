import { execFile } from "node:child_process";
import { resolve } from "node:path";

/** Notification bodies may be drawn as markup, and part of the text comes from the source, so nothing in it can be a tag. */
export const plainText = (value, limit) => String(value ?? "").replace(/&/g, "and").replace(/[<>\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, limit);

/**
 * Desktop notifications without a window. Omarchy's own tool comes first, because a click can then open Stormtrace; other
 * desktops get notify-send. A newer alert of the same kind replaces the one before it.
 */
export function createNotifier({ root, run = execFile, log = console.error } = {}) {
  const icon = resolve(root, "icon.svg"), open = resolve(root, "start-app.sh"), shown = new Map();
  const start = (command, args) => new Promise((done, failed) => { run(command, args, { timeout: 10000 }, (error, stdout) => error ? failed(error) : done(String(stdout ?? ""))); });
  return async function notify({ kind, title, body }) {
    const text = [plainText(title, 140) || "Stormtrace", plainText(body, 400)], replace = shown.has(kind) ? ["-r", shown.get(kind)] : [];
    try {
      let id;
      try { id = await start("omarchy-notification-send", ["--app-name", "Stormtrace", "-i", icon, "-p", ...replace, ...text, "--exec", open]); }
      catch (error) {
        if (error?.code !== "ENOENT") throw error;
        id = await start("notify-send", ["--app-name=Stormtrace", `--icon=${icon}`, "-p", ...replace, "--", ...text]);
      }
      if (/^\d+$/.test(id.trim())) shown.set(kind, id.trim());
      return true;
    } catch (error) { log(`Notification failed: ${error.message}`); return false; }
  };
}
