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

const closed = new WeakSet<ChildProcess>();
/** Whether a helper is gone, with everything it said read. */
export const hasClosed = (proc: ChildProcess) => closed.has(proc);

/**
 * Follow a helper from its start. Without this, one that quits in the middle of a recording goes
 * unnoticed until someone presses Stop, and by then there is nothing left to answer.
 */
export function followCaptureHelper(proc: ChildProcess, onClosed: () => void): void {
	// Writing to one that has just quit is an error of its own, which would end the app.
	proc.stdin?.on("error", () => undefined);
	proc.once("close", () => {
		closed.add(proc);
		console.info(
			`[native-capture] the helper closed, exit code ${proc.exitCode ?? proc.signalCode}`,
		);
		onClosed();
	});
}

/** Ask a helper to finish its file. One that is gone already did, or never will. */
export function askToStop(proc: ChildProcess): void {
	if (!hasClosed(proc)) proc.stdin?.write("stop\n");
}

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
