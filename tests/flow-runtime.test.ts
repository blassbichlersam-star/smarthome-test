import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { getClockPartsInTimeZone } from "../server/automations.js";
import { FlowRuntime } from "../server/flow-runtime.js";
import { PersistentMap } from "../server/flow-state.js";
import { executeFlowGraph, matchesFlowSchedule, type FlowNode, type FlowExecutionContext } from "../server/flows.js";

function context(patch: Partial<FlowExecutionContext> = {}): FlowExecutionContext {
  const ok = async () => ({ ok: true, message: "OK" });
  return {
    triggerType: "manual", readBundleValue: () => null, readDeviceOnline: () => true,
    readPinValue: () => 0, executeBundle: ok, setPin: ok, activateScene: ok,
    triggerAutomation: ok, publishMqtt: ok, ...patch,
  };
}

function chain(...items: [FlowNode["type"], FlowNode["config"]][]) {
  const nodes = items.map(([type, config], i) => ({ id: String(i), type, config, x: i * 200, y: 0 }));
  const edges = items.slice(1).map((_, i) => ({ id: "e" + i, from: String(i), to: String(i + 1) }));
  return { id: 1, nodes, edges };
}

test("Schedule uses configured local time, weekdays and exact minutes, including the repeated DST hour", async () => {
  const runtime = new FlowRuntime(() => {});
  const cfg = { mode: "clock", time_hhmm: "02:30", weekdays: [0] };
  const graph = chain(["in_schedule", cfg], ["time_clock", { after_hhmm: "22:00", before_hhmm: "06:00" }], ["time_weekdays", { weekdays: [0] }]);
  const first = getClockPartsInTimeZone(new Date("2026-10-25T00:30Z"), "Europe/Berlin");
  const second = getClockPartsInTimeZone(new Date("2026-10-25T01:30Z"), "Europe/Berlin");
  assert.equal(matchesFlowSchedule(cfg, first), true);
  assert.equal(matchesFlowSchedule(cfg, { ...first, minute: 29 }), false);
  assert.equal(matchesFlowSchedule(cfg, { ...first, weekday: 1 }), false);
  assert.equal(matchesFlowSchedule({ mode: "solar", offset_min: 30 }, { hour: 0, minute: 10, weekday: 5 }, { sunset_hhmm: "23:40" }), true);
  assert.equal(runtime.claimMinute(1, "25", first.hhmm), true);
  assert.equal(runtime.claimMinute(1, "25", second.hhmm), false);
  assert.equal(runtime.claimMinute(2, "25", second.hhmm), true);
  assert.equal(runtime.claimMinute(1, "26", first.hhmm), true);
  const result = await runtime.run(graph, () => context({ triggerType: "schedule", clock: first }), true);
  assert.equal(result.trace.at(-1)?.active, true);
});

test("Flow cooldown and debounce keys remain isolated across copies of a graph", async () => {
  for (const [type, cfg] of [["logic_debounce", { window_ms: 5000 }], ["time_interval", { interval_s: 30 }]] as const) {
    const { nodes, edges } = chain(["in_manual", {}], [type, cfg]);
    const shared = { lastRunByNode: new Map(), debounceByNode: new Map(), now: new Date("2026-06-11T00:00Z") };
    const run = async (id: number) => (await executeFlowGraph(nodes, edges, context({ ...shared, stateKeyPrefix: id + ":" }))).trace[1].active;
    assert.equal(await run(1), true);
    assert.equal(await run(1), false);
    assert.equal(await run(2), true);
  }
});

test("A cancelled wait releases the flow and cannot dispatch subsequent commands", async () => {
  const runtime = new FlowRuntime(() => {});
  const graph = chain(["in_manual", {}], ["time_timer", { seconds: 60 }], ["out_device_on", { bundle_id: 7 }]);
  let sent = 0;
  const run = runtime.run(graph, () => context({ executeBundle: async () => {
    sent++;
    return { ok: true, message: "sent" };
  } }), true);
  assert.equal(runtime.isRunning(1), true);
  runtime.cancel(1);
  await assert.rejects(run, { name: "AbortError" });
  assert.equal(runtime.isRunning(1), false);
  assert.equal(sent, 0);
});

test("An IEC timer reset removes the old wake-up and a completed timer fires once", async () => {
  const runtime = new FlowRuntime(() => {});
  const graph = chain(["in_device_online", { device_id: 1 }], ["time_ton", { pt_ms: 40 }], ["out_device_on", { bundle_id: 7 }]);
  const iecTimers = new Map();
  let sent = 0;
  const makeContext = (online: boolean) => () => context({ iecTimers, readDeviceOnline: () => online,
    executeBundle: async () => { sent++; return { ok: true, message: "sent" }; },
  });
  await runtime.run(graph, makeContext(true), true);
  await runtime.run(graph, makeContext(false), true);
  await delay(110);
  assert.equal(sent, 0);
  assert.equal(iecTimers.get("1").started_at_ms, null);
  await runtime.run(graph, makeContext(true), true);
  await delay(110);
  assert.equal(sent, 1);
  runtime.stop();
});

test("PersistentMap reports values that cannot be written as JSON", () => {
  const values = new PersistentMap<unknown>("var", {
    upsertFlowRuntimeState() { assert.fail("Storage must not receive unserializable data"); },
    deleteFlowRuntimeState() {},
  });
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  for (const invalid of [cyclic, undefined, 1n]) {
    assert.equal(values.setSafe("key", invalid).ok, false);
    assert.equal(values.has("key"), false);
  }
});
