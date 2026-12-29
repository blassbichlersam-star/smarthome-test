import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { TestBridgeClient } from "../test-suite/bridge-client.js";

async function freePort() {
  const listener = net.createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const address = listener.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>(resolve => listener.close(() => resolve()));
  return address.port;
}

test("Simulator manages an isolated server, synchronizes devices and removes presets without storing tokens", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-simulator-"));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}/api/sim`;
  const child = spawn(process.execPath, ["--import", "tsx", "test-suite/server.ts"], {
    env: { ...process.env, TEST_SUITE_HOST: "127.0.0.1", TEST_SUITE_PORT: String(port), TEST_SUITE_DATA_DIR: dir },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  child.stderr.on("data", chunk => logs += chunk);
  async function send(route: string, method: string, body?: unknown) {
    const response = await fetch(base + route, {
      method, headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(12000),
    });
    const data = await response.json();
    assert.ok(response.ok, `${method} ${route} failed: ${JSON.stringify(data)}`);
    return data;
  }
  try {
    for (let i = 0; i < 80; i++) {
      if (child.exitCode !== null) assert.fail(logs);
      if (await fetch(base + "/presets").then(r => r.ok, () => false)) break;
      await delay(100);
    }
    const target = await freePort();
    const key = "test-run-bridge-key";
    const start = await send("/instance/start", "POST", { port: target, api_key: key });
    assert.equal(start.health.mode, "test");
    assert.equal(start.health.port, target);
    const client = new TestBridgeClient(start.url, key);
    await client.verifyTestTarget();
    assert.equal(client.verified, true);
    client.setTarget(start.url, "incorrect");
    assert.equal(client.verified, false);
    await assert.rejects(client.verifyTestTarget(), /Schlüssel/);
    await assert.rejects(client.request("/api/test-bridge/ble/writes"), /verbinden/);
    await assert.rejects(client.request("https://example.invalid"), /Pfad/);

    await send("/target", "POST", { target_url: start.url, api_key: key });
    const mcu = await send("/mcu", "POST", { board_id: "esp32-devkit-30", device_token: "do-not-export" });
    assert.ok(mcu.id);
    assert.equal(mcu.device_token, undefined);
    const status = await send("/status", "GET");
    assert.equal(status.verified, true);
    assert.equal(status.health.virtualMcu, 1);
    assert.equal(status.mcu_devices[0].device_token, undefined);
    const saved = await send("/presets", "POST", { name: "Test" });
    const file = path.join(dir, "presets", saved.id + ".json");
    assert.doesNotMatch(fs.readFileSync(file, "utf8"), /do-not-export/);
    await send("/presets/" + saved.id + "/load", "POST");
    await send("/presets/" + saved.id, "DELETE");
    assert.equal(fs.existsSync(file), false);
    assert.deepEqual(await send("/presets", "GET"), []);
    await send("/instance/stop", "POST");
    assert.equal((await send("/status", "GET")).managed_running, false);
  } finally {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await once(child, "exit");
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
