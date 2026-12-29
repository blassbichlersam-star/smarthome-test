import { executeFlowGraph, type FlowEdge, type FlowExecutionContext, type FlowNode } from "./flows.js";

type Graph = { id: number; nodes: FlowNode[]; edges: FlowEdge[] };
type ContextFactory = () => FlowExecutionContext;

/** A flow has at most one live evaluation and one wake-up for its next IEC deadline. */
export class FlowRuntime {
  private running = new Map<number, AbortController>();
  private timers = new Map<number, NodeJS.Timeout>();
  private slots = new Set<string>();
  private day = "";

  constructor(private readonly report: (id: number, error: string | null) => void) {}

  isRunning(id: number) {
    return this.running.has(id);
  }

  claimMinute(id: number, day: string, hhmm: string): boolean {
    if (day !== this.day) {
      this.slots.clear();
      this.day = day;
    }
    const key = `${id}:${hhmm}`;
    if (this.slots.has(key) || this.isRunning(id)) return false;
    this.slots.add(key);
    return true;
  }

  cancel(id: number) {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    this.running.get(id)?.abort();
  }

  stop() {
    for (const id of this.timers.keys()) this.cancel(id);
    for (const id of this.running.keys()) this.cancel(id);
  }

  async run(graph: Graph, context: ContextFactory, scheduleTimers: boolean) {
    const { id, nodes, edges } = graph;
    if (this.running.has(id)) throw new Error("Flow läuft bereits.");
    const controller = new AbortController();
    this.cancel(id);
    this.running.set(id, controller);
    try {
      const result = await executeFlowGraph(nodes, edges, { ...context(), signal: controller.signal });
      controller.signal.throwIfAborted();
      this.report(id, result.ok ? null : result.trace.find(t => !t.ok)?.message || "Flow fehlgeschlagen.");
      // Every evaluation recomputes all timers, including resets. A previous
      // callback must never replay an obsolete input after a reset.
      const next = Math.min(...(result.pending_timers ?? []).map(t => t.fire_at_ms));
      if (scheduleTimers && Number.isFinite(next)) {
        const timer = setTimeout(() => {
          this.timers.delete(id);
          this.trigger(graph, context);
        }, Math.max(1, next - Date.now()));
        timer.unref();
        this.timers.set(id, timer);
      }
      return result;
    } catch (err) {
      if (!controller.signal.aborted) this.report(id, err instanceof Error ? err.message : String(err));
      throw err;
    } finally {
      this.running.delete(id);
    }
  }

  trigger(graph: Graph, context: ContextFactory) {
    if (this.isRunning(graph.id)) return;
    void this.run(graph, context, true).catch((err) => {
      if (err?.name !== "AbortError") console.error(`[Flow #${graph.id}]`, err);
    });
  }
}
