import { spawnSync, type ChildProcess } from "node:child_process";
import { spawnAgentProcess } from "./registry";

export interface FreebuffRunOptions {
  executable: string;
  workDir: string;
  prompt: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  registerProcess?: (child: ChildProcess) => void;
  isCancelled?: () => boolean;
  onOutput?: (chunk: string, stream: "stdout" | "stderr") => void;
  onStep?: (title: string, detail: string) => void;
}

export interface FreebuffRunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  cancelled: boolean;
  summary: string;
  error?: string;
}

const PROMPT_PATTERN = /Enter a coding task/g;

export function stripTerminalFormatting(value: string): string {
  return value
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, " ")
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, " ")
    .replace(/\x1b[()][A-Za-z0-9]/g, " ")
    .replace(/\x1b[=>]/g, " ")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function killProcessTree(child: ChildProcess): void {
  if (!child.pid) {
    try {
      child.kill();
    } catch {
      // ignore
    }
    return;
  }
  if (process.platform === "win32") {
    try {
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    } catch {
      try {
        child.kill();
      } catch {
        // ignore
      }
    }
  } else {
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
  }
}

function summarize(stdout: string): string {
  const cleaned = stripTerminalFormatting(stdout);
  if (!cleaned) return "Freebuff completed the task.";
  const tail = cleaned.slice(-2000);
  return tail || "Freebuff completed the task.";
}

export function runFreebuffInteractive(options: FreebuffRunOptions): Promise<FreebuffRunResult> {
  const timeoutMs = options.timeoutMs ?? 30 * 60 * 1000;
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let sent = false;
    let completed = false;
    let timedOut = false;
    let cancelled = false;
    let promptCount = 0;
    let promptTail = "";
    let secondEnter: NodeJS.Timeout | null = null;
    let sendTimer: NodeJS.Timeout | null = null;
    let cancelTimer: NodeJS.Timeout | null = null;
    let timeoutTimer: NodeJS.Timeout | null = null;
    let completionTimer: NodeJS.Timeout | null = null;
    let child: ChildProcess;

    const cleanup = () => {
      if (secondEnter) clearTimeout(secondEnter);
      if (sendTimer) clearTimeout(sendTimer);
      if (cancelTimer) clearInterval(cancelTimer);
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (completionTimer) clearTimeout(completionTimer);
    };

    const finish = (result: FreebuffRunResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const stop = () => {
      try {
        killProcessTree(child);
      } catch {
        // ignore
      }
    };

    try {
      child = spawnAgentProcess(options.executable, ["--cwd", options.workDir, "--trust-agents"], {
        cwd: options.workDir,
        env: options.env,
        keepStdinOpen: true,
      });
    } catch (err) {
      resolve({
        exitCode: null,
        stdout: "",
        stderr: "",
        timedOut: false,
        cancelled: false,
        summary: "",
        error: err instanceof Error ? err.message : String(err),
      });
      return;
    }
    options.registerProcess?.(child);

    const sendPrompt = () => {
      if (sent || settled) return;
      sent = true;
      const text = options.prompt.replace(/[\r\n]+/g, " ").trim();
      try {
        child.stdin?.write(`${text}\r`);
      } catch (err) {
        finish({
          exitCode: null,
          stdout,
          stderr,
          timedOut: false,
          cancelled: false,
          summary: summarize(stdout),
          error: err instanceof Error ? err.message : String(err),
        });
        return;
      }
      options.onStep?.("Freebuff prompt sent", text.slice(0, 500));
      secondEnter = setTimeout(() => {
        if (settled || completed) return;
        try {
          child.stdin?.write("\r");
        } catch {
          // ignore
        }
      }, 2500);
    };

    const handleOutput = (chunk: string, stream: "stdout" | "stderr") => {
      if (stream === "stdout") {
        stdout += chunk;
        if (stdout.length > 240_000) stdout = stdout.slice(-240_000);
      } else {
        stderr += chunk;
        if (stderr.length > 120_000) stderr = stderr.slice(-120_000);
      }
      options.onOutput?.(chunk, stream);
      if (stream !== "stdout" || settled) return;
      const combined = promptTail + chunk;
      promptCount += (combined.match(PROMPT_PATTERN) || []).length;
      promptTail = combined.slice(-20);
      if (!sent && !sendTimer && promptCount >= 1) {
        sendTimer = setTimeout(() => {
          sendTimer = null;
          sendPrompt();
        }, 3000);
      }
      if (sent && !completed && promptCount >= 2) {
        completed = true;
        options.onStep?.("Freebuff task completed", "Freebuff returned to the coding task prompt.");
        completionTimer = setTimeout(() => {
          stop();
          finish({
            exitCode: 0,
            stdout,
            stderr,
            timedOut: false,
            cancelled: false,
            summary: summarize(stdout),
          });
        }, 750);
      }
    };

    child.stdout?.on("data", (chunk) => handleOutput(chunk.toString(), "stdout"));
    child.stderr?.on("data", (chunk) => handleOutput(chunk.toString(), "stderr"));
    child.on("error", (err) => {
      finish({
        exitCode: null,
        stdout,
        stderr,
        timedOut: false,
        cancelled: false,
        summary: summarize(stdout),
        error: err.message,
      });
    });
    child.on("close", (code) => {
      if (settled) return;
      if (completed) {
        finish({
          exitCode: 0,
          stdout,
          stderr,
          timedOut: false,
          cancelled: false,
          summary: summarize(stdout),
        });
        return;
      }
      finish({
        exitCode: code,
        stdout,
        stderr,
        timedOut,
        cancelled,
        summary: summarize(stdout),
        error: cancelled ? undefined : `Freebuff exited before completing the task (code ${code ?? "unknown"}).`,
      });
    });

    timeoutTimer = setTimeout(() => {
      if (settled || completed) return;
      timedOut = true;
      stop();
      finish({
        exitCode: null,
        stdout,
        stderr,
        timedOut: true,
        cancelled: false,
        summary: summarize(stdout),
        error: "Freebuff timed out.",
      });
    }, timeoutMs);

    cancelTimer = setInterval(() => {
      if (settled || completed) return;
      if (options.isCancelled?.()) {
        cancelled = true;
        stop();
        finish({
          exitCode: null,
          stdout,
          stderr,
          timedOut: false,
          cancelled: true,
          summary: summarize(stdout),
        });
      }
    }, 250);
  });
}

export function testFreebuffDoctor(executable: string, timeoutMs = 30_000): Promise<{ ok: boolean; message: string; version: string | null; output: string }> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let child: ChildProcess;
    try {
      child = spawnAgentProcess(executable, ["doctor"], {
        cwd: process.cwd(),
      });
    } catch (err) {
      resolve({ ok: false, message: err instanceof Error ? err.message : String(err), version: null, output: "" });
      return;
    }
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      killProcessTree(child);
      resolve({ ok: false, message: "Freebuff doctor timed out.", version: null, output: `${stdout}\n${stderr}`.trim() });
    }, timeoutMs);
    child.stdout?.on("data", (chunk) => {
      stdout += chunk.toString();
      if (stdout.length > 60_000) stdout = stdout.slice(-60_000);
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 60_000) stderr = stderr.slice(-60_000);
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: false, message: err.message, version: null, output: `${stdout}\n${stderr}`.trim() });
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const output = `${stdout}\n${stderr}`.trim();
      const versionMatch = output.match(/Freebuff CLI\s+([^\s]+)/i);
      const version = versionMatch ? `freebuff ${versionMatch[1]}` : null;
      const checksMatch = output.match(/(\d+)\s+checks?\s+passed/i);
      const ok = code === 0 && /Freebuff doctor/i.test(output);
      resolve({
        ok,
        message: ok
          ? `Freebuff CLI connected${version ? `: ${version}` : ""}${checksMatch ? `; doctor ${checksMatch[1]} checks passed` : "; doctor passed"}.`
          : `Freebuff doctor failed${code !== null ? ` (code ${code})` : ""}: ${(stderr || stdout || "no output").slice(-300)}`,
        version,
        output,
      });
    });
  });
}
