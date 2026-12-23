// Puts Koffi's Windows module, which electron/clipkeep/windowsApi.ts calls Windows through, in
// electron/native/bin/win32-x64/. npm only installs it on Windows, and the installer can be made
// elsewhere, so it comes straight from the npm registry, checked against a fixed checksum.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const VERSION = "3.5.1";
const URL = `https://registry.npmjs.org/@koromix/koffi-win32-x64/-/koffi-win32-x64-${VERSION}.tgz`;
const SHA512 =
	"bQum9wgEKRQKlMSRdbt2AMFO14SJLgOqKiJUdoQLwQXu1Qx9nbj8lAVezayDk68ZbSSI+CyXLQYp0PD2OI06yg==";

const folder = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"../electron/native/bin/win32-x64",
);
const target = path.join(folder, `koffi-${VERSION}.node`);

if (!existsSync(target)) {
	const temporary = mkdtempSync(path.join(tmpdir(), "koffi-"));
	try {
		// curl, because Node's own fetch ignores a proxy that a build machine may need.
		const file = path.join(temporary, "koffi.tgz");
		execFileSync("curl", ["-sSfL", "-o", file, URL], { stdio: "inherit" });
		const data = readFileSync(file);
		if (createHash("sha512").update(data).digest("base64") !== SHA512) {
			throw new Error("The downloaded Koffi module does not have the expected checksum");
		}
		execFileSync("tar", ["-xzf", "koffi.tgz"], { cwd: temporary });
		mkdirSync(folder, { recursive: true });
		const partial = `${target}.partial`;
		writeFileSync(partial, readFileSync(path.join(temporary, "package/win32_x64/koffi.node")));
		renameSync(partial, target);
	} finally {
		rmSync(temporary, { recursive: true, force: true });
	}
	console.log(`Fetched Koffi ${VERSION} for Windows`);
}
