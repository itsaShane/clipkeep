// @vitest-environment node
import { spawn } from "node:child_process";
import { once } from "node:events";
import { expect, it } from "vitest";
import { endCaptureHelper } from "./captureHelper";

const helper = async (code: string) => {
	const proc = spawn(process.execPath, [
		"-e",
		`${code}; setInterval(() => {}, 1000); console.log("ready")`,
	]);
	await once(proc.stdout, "data");
	return proc;
};

it("ends a helper that kept running", async () => {
	const proc = await helper("");
	await endCaptureHelper(proc);
	expect(proc.signalCode ?? proc.exitCode).not.toBeNull();
	// Once it's gone there is nothing left to do.
	await endCaptureHelper(proc);
});

it.skipIf(process.platform === "win32")("forces one that ignores the request", async () => {
	const proc = await helper("process.on('SIGTERM', () => {})");
	await endCaptureHelper(proc, 200);
	expect(proc.signalCode).toBe("SIGKILL");
});
