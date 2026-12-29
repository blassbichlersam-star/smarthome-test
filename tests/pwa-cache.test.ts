import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

test("PWA keeps other caches, only handles public assets, and falls back offline within its own cache", async () => {
  const origin = "https://home.local";
  const listeners: Record<string, (event: any) => void> = {};
  const removed: string[] = [];
  const assets = new Set<string>();
  const cache = {
    addAll(requests: Request[]) { requests.forEach(r => assets.add(new URL(r.url).pathname)); },
    match(key: string) { return assets.has(key) ? new Response(key) : undefined; },
  };
  vm.runInNewContext(fs.readFileSync("public/sw.js", "utf8"), {
    self: {
      location: { origin }, clients: { claim() {} }, skipWaiting() {},
      addEventListener(name: string, fn: (event: any) => void) { listeners[name] = fn; },
    },
    caches: {
      keys: async () => ["another-app", "smarthome-shell-v11", "smarthome-shell-v12"],
      delete: async (name: string) => removed.push(name),
      open: async (name: string) => { assert.equal(name, "smarthome-shell-v12"); return cache; },
    },
    URL, Response, Request: class extends Request {
      constructor(url: string) { super(new URL(url, origin)); }
    },
    fetch: async () => { throw new Error("offline"); },
  });
  const lifetime: Promise<void>[] = [];
  for (const phase of ["install", "activate"]) {
    listeners[phase]({ waitUntil(task: Promise<void>) { lifetime.push(task); } });
    await Promise.all(lifetime);
  }
  assert.deepEqual(removed, ["smarthome-shell-v11"]);
  for (const [, src] of fs.readFileSync("public/index.html", "utf8").matchAll(/(?:src|href)="(\/[^"]+)"/g)) {
    assert.ok(assets.has(src), `Missing shell dependency: ${src}`);
  }
  function handle(url: string, mode = "cors", method = "GET") {
    let reply: Promise<Response> | undefined;
    listeners.fetch({
      request: { url: new URL(url, origin).href, mode, method },
      respondWith(task: Promise<Response>) { reply = task; },
    });
    return reply;
  }
  for (const path of ["/api/me", "/ws/ui", "/install.sh", "/unknown", "https://other.invalid/app.js"]) {
    assert.equal(handle(path, "navigate"), undefined);
  }
  assert.equal(handle("/app.js", "cors", "POST"), undefined);
  assert.equal(await (await handle("/boards", "navigate"))?.text(), "/index.html");
  assert.equal(await (await handle("/vendor/esptool.mjs?version=1"))?.text(), "/vendor/esptool.mjs");
  assets.clear();
  assert.equal((await handle("/app.js"))?.status, 503);
});
