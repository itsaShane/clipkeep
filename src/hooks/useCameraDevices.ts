import { useCallback, useEffect, useRef, useState } from "react";
import { loadUserPreferences, saveUserPreferences } from "../lib/userPreferences";

export interface CameraDevice {
	deviceId: string;
	label: string;
	groupId: string;
}

/** The webcam to use: the one that was last picked if it is there, or else the one in use. */
export function chooseCamera(
	devices: CameraDevice[],
	picked: { deviceId: string; label: string } | null,
	currentId: string,
): string {
	const choice =
		devices.find((device) => device.deviceId === picked?.deviceId) ??
		// In another USB port, the same webcam can get another ID.
		devices.find((device) => device.label === picked?.label) ??
		devices.find((device) => device.deviceId === currentId) ??
		devices[0];
	return choice?.deviceId ?? "";
}

/**
 * `inUse` keeps the webcam that is being recorded, whichever ones are plugged in meanwhile. One that
 * is unplugged stays chosen until another is picked: a camera must not go on by itself.
 */
export function useCameraDevices(enabled: boolean = false, inUse: boolean = false) {
	const [devices, setDevices] = useState<CameraDevice[]>([]);
	const [selectedDeviceId, setSelectedDeviceId] = useState<string>("");
	const [isLoading, setIsLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const selectedDeviceIdRef = useRef(selectedDeviceId);
	selectedDeviceIdRef.current = selectedDeviceId;
	const [looks, setLooks] = useState(0);
	const lookAgain = useCallback(() => setLooks((count) => count + 1), []);
	const inUseRef = useRef(inUse);
	inUseRef.current = inUse;

	// biome-ignore lint/correctness/useExhaustiveDependencies: looking again starts all of it again
	useEffect(() => {
		if (!enabled) return;
		let mounted = true;

		const loadDevices = async (event?: Event) => {
			try {
				setIsLoading(true);
				setError(null);

				// Enumerate without requesting a second stream; the recorder handles
				// the real acquisition. Unlabeled devices fall back to their device ID.
				const allDevices = await navigator.mediaDevices.enumerateDevices();
				const videoInputs = allDevices
					.filter((device) => device.kind === "videoinput")
					.map((device) => ({
						deviceId: device.deviceId,
						label: device.label || `Camera ${device.deviceId.slice(0, 8)}`,
						groupId: device.groupId,
					}));

				if (mounted) {
					setDevices(videoInputs);
					const currentId = selectedDeviceIdRef.current;
					const { webcam } = loadUserPreferences();
					const next = chooseCamera(videoInputs, webcam, currentId);
					const isPicked = videoInputs.some(
						(d) => d.deviceId === next && d.label === webcam?.label,
					);
					if (!event || !currentId || (isPicked && !inUseRef.current)) setSelectedDeviceId(next);
					setIsLoading(false);
				}
			} catch (err) {
				if (mounted) {
					setError(err instanceof Error ? err.message : "Failed to load cameras");
					setIsLoading(false);
				}
			}
		};

		void loadDevices();

		navigator.mediaDevices.addEventListener("devicechange", loadDevices);
		return () => {
			mounted = false;
			navigator.mediaDevices.removeEventListener("devicechange", loadDevices);
		};
	}, [enabled, looks]);

	const pickDevice = useCallback(
		(deviceId: string) => {
			setSelectedDeviceId(deviceId);
			const label = devices.find((device) => device.deviceId === deviceId)?.label;
			if (label) saveUserPreferences({ webcam: { deviceId, label } });
		},
		[devices],
	);

	return { devices, selectedDeviceId, pickDevice, lookAgain, isLoading, error };
}
