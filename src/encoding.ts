export function base64(bytes: ArrayBuffer | Uint8Array): string {
	const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
	let s = "";
	const chunk = 0x8000;
	for (let i = 0; i < arr.length; i += chunk) {
		s += String.fromCharCode(...arr.subarray(i, i + chunk));
	}
	return btoa(s);
}

export function base64url(bytes: ArrayBuffer | Uint8Array): string {
	return base64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
