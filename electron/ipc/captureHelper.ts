import type { ChildProcess } from "node:child_process";

const running = (proc: ChildProcess) =>
	proc.pid !== undefined && proc.exitCode === null && proc.signalCode === null;

const waitForExit = (proc: ChildProcess, ms: number) =>
	new Promise<void>((resolve) => {
		if (!running(proc)) return resolve();
		const done = () => {
			clearTimeout(timer);
			proc.off("exit", done);
			resolve();
		};
		const timer = setTimeout(done, ms);
		proc.once("exit", done);
	});

/**
 * Make sure a capture helper that didn't stop when asked is gone. The app forgets about it after
 * this, so one that kept running would go on recording the screen with no way to stop it.
 */
export async function endCaptureHelper(proc: ChildProcess, patienceMs = 3000): Promise<void> {
	if (!running(proc)) return;
	console.warn("[native-capture] the helper didn't stop when asked, ending it");
	proc.kill();
	await waitForExit(proc, patienceMs);
	if (!running(proc)) return;
	proc.kill("SIGKILL");
	await waitForExit(proc, patienceMs);
}
