import { spawn } from "node:child_process";

// Let the OS assign a free port when the child binds. Guessing a port before
// spawning creates a race between parallel test files and other local services.
export async function spawnTestServer(env: NodeJS.ProcessEnv) {
  const proc = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    env: {
      ...env,
      SMARTHOME_HOST: "127.0.0.1",
      SMARTHOME_PORT: "0",
      SMARTHOME_HTTPS_PORT: "0",
      SMARTHOME_NO_LISTEN: "0",
    },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  let logs = "";
  const collect = (chunk: Buffer) => { logs = (logs + String(chunk)).slice(-8192); };
  proc.stdout.on("data", collect);
  proc.stderr.on("data", collect);
  try {
    const port = await new Promise<number>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Server startup timed out")), 15000);
      const exited = (code: number | null) => {
        clearTimeout(timeout);
        reject(new Error(`Server exited during startup (code ${code})`));
      };
      proc.once("error", err => {
        clearTimeout(timeout);
        reject(err);
      });
      proc.once("exit", exited);
      proc.once("message", (msg: { port: number }) => {
        clearTimeout(timeout);
        proc.off("exit", exited);
        resolve(msg.port);
      });
    });
    const baseUrl = `http://127.0.0.1:${port}`;
    const health = await fetch(baseUrl + "/api/health", { signal: AbortSignal.timeout(5000) });
    if (!health.ok) throw new Error(`Health check failed (${health.status})`);
    return { proc, baseUrl, port, getLogs: () => logs };
  } catch (error) {
    proc.kill();
    throw new Error(`${error}\n${logs}`, { cause: error });
  }
}
