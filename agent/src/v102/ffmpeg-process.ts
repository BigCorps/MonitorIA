import { spawn } from "node:child_process";

export type RunResult = { code: number; stdout: string; stderr: string };

/** Never settle before close: callers may release source leases and a CPU slot. */
export function runFfmpeg(
  executable: string,
  args: string[],
  timeoutMs: number,
  signal?: AbortSignal,
  killGraceMs = 2_000,
): Promise<RunResult> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let stdout = "";
    let stderr = "";
    let failure: Error | undefined;
    let escalation: NodeJS.Timeout | undefined;
    const terminate = (reason: Error) => {
      if (failure) return;
      failure = reason;
      child.kill("SIGTERM");
      escalation = setTimeout(() => child.kill("SIGKILL"), killGraceMs);
    };
    const abort = () => terminate(new Error("video_work_cancelled"));
    const timer = setTimeout(() => terminate(new Error("A operação do FFmpeg excedeu o limite.")), timeoutMs);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    // Bound diagnostic memory for long or broken encodes.
    child.stdout.on("data", c => { stdout = (stdout + String(c)).slice(-64 * 1024); });
    child.stderr.on("data", c => { stderr = (stderr + String(c)).slice(-64 * 1024); });
    child.once("error", error => { failure ??= error; });
    child.once("close", code => {
      clearTimeout(timer);
      clearTimeout(escalation);
      signal?.removeEventListener("abort", abort);
      if (failure) reject(failure);
      else resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}
