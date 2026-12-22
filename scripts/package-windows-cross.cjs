// Build the Windows installer on Linux or a Mac, without Wine.
//   npx vite build && node scripts/package-windows-cross.cjs
//
// electron-builder normally runs two Windows programs for this. One sets the icon and version of
// the .exe, which `resedit` does here instead. The other is the new installer itself, run once to
// pull its uninstaller out; electron-builder can also read it directly, but only offers that on Macs.
const fs = require("node:fs");
const path = require("node:path");
const macosVersion = require("app-builder-lib/out/util/macosVersion");
const { build, Platform, Arch } = require("electron-builder");
const pkg = require("../package.json");

macosVersion.isMacOsCatalina = () => true;

async function setIconAndVersion({ appOutDir, packager }) {
	const { NtExecutable, NtExecutableResource, Resource, Data } = await import("resedit");
	const file = path.join(appOutDir, `${packager.appInfo.productFilename}.exe`);
	const exe = NtExecutable.from(fs.readFileSync(file));
	const resources = NtExecutableResource.from(exe);

	const icon = Data.IconFile.from(
		fs.readFileSync(path.join(__dirname, "../icons/icons/win/icon.ico")),
	);
	const [group] = Resource.IconGroupEntry.fromEntries(resources.entries);
	Resource.IconGroupEntry.replaceIconsForResource(
		resources.entries,
		group.id,
		group.lang,
		icon.icons.map((item) => item.data),
	);

	const [version] = Resource.VersionInfo.fromEntries(resources.entries);
	const language = version.getAllLanguagesForStringValues()[0];
	version.setFileVersion(`${pkg.version}.0`, language.lang);
	version.setProductVersion(`${pkg.version}.0`, language.lang);
	version.setStringValues(language, {
		FileDescription: pkg.productName,
		ProductName: pkg.productName,
		CompanyName: pkg.author,
		InternalName: pkg.productName,
		OriginalFilename: `${pkg.productName}.exe`,
		LegalCopyright: "MIT licence. Based on OpenScreen by Siddharth Vaddem.",
	});
	version.outputToResourceEntries(resources.entries);
	resources.outputResource(exe);
	fs.writeFileSync(file, Buffer.from(exe.generate()));
}

build({
	targets: Platform.WINDOWS.createTarget(["nsis"], Arch.x64),
	config: {
		extends: "./electron-builder.json5",
		win: { signAndEditExecutable: false },
		afterPack: setIconAndVersion,
	},
}).catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
