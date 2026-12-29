interface BridgeHealth {
  ok: boolean;
  mode: string;
}

const HEALTH = "/api/test-bridge/health";

export class TestBridgeClient {
  private url = "";
  private key = "";
  private revision = 0;
  private health: BridgeHealth | null = null;

  constructor(baseUrl: string, apiKey: string) {
    this.setTarget(baseUrl, apiKey);
  }

  get baseUrl() { return this.url; }
  get apiKey() { return this.key; }
  get verified() { return this.health !== null; }
  get lastHealth() { return this.health; }

  reset() {
    this.revision++;
    this.health = null;
  }

  setTarget(baseUrl: string, apiKey: string) {
    const target = new URL(baseUrl);
    if (!["http:", "https:"].includes(target.protocol) || target.username || target.password || target.search || target.hash) {
      throw new Error("Bitte eine HTTP(S)-Adresse ohne Zugangsdaten, Parameter oder Fragment angeben.");
    }
    this.reset();
    this.url = target.href.replace(/\/+$/, "");
    this.key = apiKey;
  }

  wsDeviceUrl(): string {
    if (!this.verified) throw new Error("Bitte zuerst mit einer Test-Instanz verbinden.");
    return this.baseUrl.replace(/^http/i, "ws") + "/ws/device";
  }

  async verifyTestTarget(): Promise<BridgeHealth> {
    const revision = this.revision;
    try {
      const data = await this.request<BridgeHealth>(HEALTH);
      if (revision !== this.revision) throw new Error("Testziel wurde gewechselt.");
      if (data?.ok !== true || data.mode !== "test") {
        throw new Error("Sicherheitsblockade: Zielserver ist keine SmartHome Test-Instanz.");
      }
      this.health = data;
      return data;
    } catch (err) {
      if (revision === this.revision) this.health = null;
      throw err;
    }
  }

  async request<T = unknown>(endpoint: string, init: RequestInit = {}): Promise<T> {
    if (!endpoint.startsWith("/api/test-bridge/")) throw new Error("Ungültiger Test-Bridge-Pfad.");
    const url = new URL(this.baseUrl + endpoint);
    const prefix = this.baseUrl + "/api/test-bridge/";
    if (!url.href.startsWith(prefix)) {
      throw new Error("Ungültiger Test-Bridge-Pfad.");
    }
    if (!this.verified && endpoint !== HEALTH) throw new Error("Bitte zuerst mit einer Test-Instanz verbinden.");
    const headers = new Headers(init.headers);
    headers.set("X-Test-Api-Key", this.apiKey);
    if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    const res = await fetch(url, {
      ...init, headers, redirect: "error", signal: init.signal ?? AbortSignal.timeout(4000),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 404 && endpoint === HEALTH) {
      throw new Error("Sicherheitsblockade: Zielserver bietet keine Test-Bridge an.");
    }
    if (!res.ok) {
      throw new Error(typeof data?.detail === "string" ? data.detail : `Bridge-Fehler ${res.status}`);
    }
    return data as T;
  }
}
