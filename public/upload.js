// Upload page: collects the download files, renders listing mockups from the design in the
// browser, and sends everything to the worker. The token in the URL hash authorizes it.

import { describeFile, fmtSize } from "./helpers.js";
import { drawOwn, H, MOCKUPS, W } from "./mockups.js";

const THUMB = 0.4; // preview scale

const $ = (id) => document.getElementById(id);
const token = decodeURIComponent(location.hash.slice(1));
const api = (path) => `/api/upload/${encodeURIComponent(token)}${path}`;

const state = {
	files: [], // File[]
	design: null, // HTMLCanvasElement
	designFile: null, // File the design was read from
	previewFile: null,
	limits: { maxFiles: 5, maxFileBytes: 20 * 1024 * 1024 },
	mockups: [], // {id, label, on, canvas}
};

const isRenderable = (f) => /^image\/(png|jpe?g|webp|gif|svg\+xml)$/.test(f.type) || f.type === "application/pdf" || /\.(pdf|svg)$/i.test(f.name);

// ---------- start -----------------------------------------------------------------------

async function start() {
	if (!token) return fail("This link is missing its code. Ask Claude for a new upload link.");
	let info;
	try {
		const res = await fetch(api(""));
		info = await res.json();
		if (!res.ok) return fail(info.error || "This link isn't valid.");
	} catch {
		return fail("Couldn't reach the server. Check your connection and reload.");
	}
	state.limits = info.limits;
	$("maxFiles").textContent = info.limits.maxFiles;
	$("status").textContent =
		info.status === "ready"
			? "You already uploaded files with this link. Uploading again replaces them."
			: "Add the files buyers will download. Listing photos are made from your design right here in your browser.";
	$("app").classList.remove("hidden");
	wire();
}

function fail(msg) {
	$("status").textContent = msg;
	$("status").className = "msg-err";
}

// ---------- files ------------------------------------------------------------------------

function wire() {
	$("addPhotos").addEventListener("click", () => $("photoInput").click());
	$("photoInput").addEventListener("change", async (e) => {
		await addOwnPhotos([...e.target.files]);
		e.target.value = "";
	});
	const drop = $("drop");
	const input = $("fileInput");
	drop.addEventListener("click", () => input.click());
	drop.addEventListener("keydown", (e) => (e.key === "Enter" || e.key === " ") && input.click());
	drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
	drop.addEventListener("dragleave", () => drop.classList.remove("over"));
	drop.addEventListener("drop", (e) => {
		e.preventDefault();
		drop.classList.remove("over");
		addFiles([...e.dataTransfer.files]);
	});
	input.addEventListener("change", () => { addFiles([...input.files]); input.value = ""; });
	$("designSelect").addEventListener("change", () => loadDesign());
	$("pdfPage").addEventListener("change", () => loadDesign());
	$("previewInput").addEventListener("change", (e) => { state.previewFile = e.target.files[0] || null; loadDesign(); });
	for (const id of ["productName", "accent", "included"]) {
		$(id).addEventListener("input", debounce(renderAll, 250));
	}
	$("uploadBtn").addEventListener("click", upload);
}

function addFiles(list) {
	const msgs = [];
	for (const f of list) {
		if (state.files.length >= state.limits.maxFiles) { msgs.push(`Only ${state.limits.maxFiles} files allowed.`); break; }
		if (f.size > state.limits.maxFileBytes) { msgs.push(`${f.name} is over 20MB.`); continue; }
		if (state.files.some((x) => x.name === f.name && x.size === f.size)) continue;
		state.files.push(f);
	}
	if (msgs.length) alert(msgs.join("\n"));
	renderFileList();
	loadDesign();
}

function renderFileList() {
	const ul = $("fileList");
	ul.innerHTML = "";
	state.files.forEach((f, i) => {
		const li = document.createElement("li");
		const name = document.createElement("span");
		name.textContent = f.name;
		const right = document.createElement("span");
		right.className = "row";
		const size = document.createElement("span");
		size.className = "muted";
		size.textContent = fmtSize(f.size);
		const rm = document.createElement("button");
		rm.className = "small";
		rm.textContent = "Remove";
		rm.onclick = () => { state.files.splice(i, 1); renderFileList(); loadDesign(); };
		right.append(size, rm);
		li.append(name, right);
		ul.append(li);
	});

	const renderable = state.files.map((f, i) => [f, i]).filter(([f]) => isRenderable(f));
	const sel = $("designSelect");
	const chosen = state.designFile;
	sel.innerHTML = "";
	for (const [f, i] of renderable) {
		const o = document.createElement("option");
		o.value = String(i);
		o.textContent = f.name;
		sel.append(o);
	}
	const kept = renderable.find(([f]) => f === chosen);
	if (kept) sel.value = String(kept[1]);
	$("designPick").classList.toggle("hidden", renderable.length === 0);
	$("previewPick").classList.toggle("hidden", !(state.files.length && renderable.length === 0));

	if (!$("included").dataset.touched) {
		$("included").value = defaultIncluded();
	}
	$("included").oninput = () => { $("included").dataset.touched = "1"; };
}

function defaultIncluded() {
	return state.files.map((f) => describeFile(f.name)).join("\n");
}

// ---------- design loading ---------------------------------------------------------------

let pdfjs;
async function loadPdfJs() {
	if (!pdfjs) {
		pdfjs = await import("/vendor/pdf.min.mjs");
		pdfjs.GlobalWorkerOptions.workerSrc = "/vendor/pdf.worker.min.mjs";
	}
	return pdfjs;
}

async function fileToDesign(file, page = 1) {
	const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
	if (isPdf) {
		const lib = await loadPdfJs();
		const doc = await lib.getDocument({ data: await file.arrayBuffer() }).promise;
		const p = await doc.getPage(Math.min(Math.max(1, page), doc.numPages));
		const base = p.getViewport({ scale: 1 });
		const scale = 2400 / Math.max(base.width, base.height);
		const vp = p.getViewport({ scale });
		const c = document.createElement("canvas");
		c.width = Math.round(vp.width);
		c.height = Math.round(vp.height);
		const cx = c.getContext("2d");
		cx.fillStyle = "#fff";
		cx.fillRect(0, 0, c.width, c.height);
		await p.render({ canvasContext: cx, canvas: c, viewport: vp }).promise;
		$("pdfPage").max = String(doc.numPages);
		return c;
	}
	const url = URL.createObjectURL(file);
	try {
		const img = new Image();
		img.decoding = "async";
		img.src = url;
		await img.decode();
		// Normalise to a canvas (SVGs without intrinsic size get 2400px).
		let w = img.naturalWidth || 2400;
		let h = img.naturalHeight || 2400;
		const s = Math.min(1, 3000 / Math.max(w, h));
		if (/svg/.test(file.type) && Math.max(w, h) < 2400) {
			const up = 2400 / Math.max(w, h);
			w *= up; h *= up;
		} else { w *= s; h *= s; }
		const c = document.createElement("canvas");
		c.width = Math.round(w);
		c.height = Math.round(h);
		c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
		return c;
	} finally {
		URL.revokeObjectURL(url);
	}
}

let loadCount = 0;
async function loadDesign() {
	const sel = $("designSelect");
	let file = null;
	if (!$("designPick").classList.contains("hidden") && sel.value !== "") file = state.files[Number(sel.value)];
	else if (state.previewFile) file = state.previewFile;
	state.designFile = file;
	const load = ++loadCount;
	const isPdf = file && (file.type === "application/pdf" || /\.pdf$/i.test(file.name));
	$("pageRow").classList.toggle("hidden", !isPdf);

	if (!file) {
		state.design = null;
		$("mockSection").classList.add("hidden");
		$("finishSection").classList.toggle("hidden", !state.files.length || !$("previewPick").classList.contains("hidden"));
		return;
	}
	try {
		const design = await fileToDesign(file, Number($("pdfPage").value) || 1);
		if (load !== loadCount) return; // a newer choice was made while this one was loading
		state.design = design;
	} catch (e) {
		if (load !== loadCount) return;
		console.error(e);
		alert(`Couldn't read ${file.name} as an image.`);
		state.design = null;
		return;
	}
	$("mockSection").classList.remove("hidden");
	$("finishSection").classList.remove("hidden");
	renderAll();
}

// ---------- mockups ----------------------------------------------------------------------

function initMockups() {
	if (state.mockups.length) return;
	state.mockups = MOCKUPS.map((m, i) => ({ ...m, on: m.id !== "tablet", canvas: null, order: i }));
}

async function addOwnPhotos(fileList) {
	initMockups();
	const msg = $("photoMsg");
	const max = state.limits.maxMockups || 10;
	let skipped = 0;
	for (const f of fileList) {
		if (state.mockups.length >= max) { skipped++; continue; }
		if (!f.type.startsWith("image/")) { skipped++; continue; }
		try {
			const img = await createImageBitmap(f);
			const order = Math.max(-1, ...state.mockups.map((m) => m.order)) + 1;
			state.mockups.push({
				id: `own-${order}`,
				label: `Your photo: ${f.name.replace(/\.[^.]+$/, "").slice(0, 40)}`,
				draw: (ctx) => drawOwn(ctx, img),
				on: true,
				canvas: null,
				order,
			});
		} catch {
			skipped++;
		}
	}
	msg.textContent = skipped ? `${skipped} file(s) skipped (not an image, or over the ${max}-photo limit).` : "";
	renderAll();
}

function renderAll() {
	if (!state.design) return;
	initMockups();
	const grid = $("mockups");
	grid.innerHTML = "";
	const ordered = [...state.mockups].sort((a, b) => a.order - b.order);
	let n = 0;
	ordered.forEach((m, idx) => {
		const c = document.createElement("canvas");
		c.width = Math.round(W * THUMB);
		c.height = Math.round(H * THUMB);
		const ctx = c.getContext("2d");
		ctx.scale(THUMB, THUMB);
		m.draw(ctx, state.design, opts());
		m.canvas = c;

		const card = document.createElement("div");
		card.className = `mock${m.on ? "" : " off"}`;
		const bar = document.createElement("div");
		bar.className = "bar";
		const lab = document.createElement("label");
		lab.className = "row";
		const cb = document.createElement("input");
		cb.type = "checkbox";
		cb.checked = m.on;
		cb.onchange = () => { m.on = cb.checked; renderAll(); };
		const t = document.createElement("span");
		t.textContent = m.label;
		lab.append(cb, t);
		const right = document.createElement("span");
		right.className = "row";
		if (m.on) {
			n++;
			const b = document.createElement("span");
			b.className = "badge";
			b.textContent = n === 1 ? "Cover" : String(n);
			right.append(b);
		}
		if (idx > 0) {
			const up = document.createElement("button");
			up.className = "small";
			up.textContent = "↑";
			up.setAttribute("aria-label", `Move ${m.label} up`);
			up.onclick = () => {
				const prev = ordered[idx - 1];
				[prev.order, m.order] = [m.order, prev.order];
				renderAll();
			};
			right.append(up);
		}
		bar.append(lab, right);
		card.append(c, bar);
		grid.append(card);
	});
}

function opts() {
	const lines = $("included").value.split("\n").map((s) => s.trim()).filter(Boolean);
	return {
		accent: $("accent").value || "#c2562b",
		name: $("productName").value.trim(),
		included: lines,
		fileCount: state.files.length,
	};
}

// ---------- upload -----------------------------------------------------------------------

function toBlob(canvas, quality = 0.9) {
	return new Promise((res) => canvas.toBlob(res, "image/jpeg", quality));
}

function renderFull(m) {
	const c = document.createElement("canvas");
	c.width = W;
	c.height = H;
	m.draw(c.getContext("2d"), state.design, opts());
	return c;
}

function previewCanvas() {
	const d = state.design;
	const s = Math.min(1, 1200 / Math.max(d.width, d.height));
	const c = document.createElement("canvas");
	c.width = Math.round(d.width * s);
	c.height = Math.round(d.height * s);
	const cx = c.getContext("2d");
	cx.fillStyle = "#fff";
	cx.fillRect(0, 0, c.width, c.height);
	cx.drawImage(d, 0, 0, c.width, c.height);
	return c;
}

function put(path, body, type, onProgress) {
	return new Promise((resolve, reject) => {
		const xhr = new XMLHttpRequest();
		xhr.open("PUT", api(path));
		xhr.setRequestHeader("Content-Type", type || "application/octet-stream");
		xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded);
		xhr.onload = () => {
			let j = {};
			try { j = JSON.parse(xhr.responseText); } catch {}
			xhr.status < 300 ? resolve(j) : reject(new Error(j.error || `Upload failed (${xhr.status})`));
		};
		xhr.onerror = () => reject(new Error("Network error during upload"));
		xhr.send(body);
	});
}

async function upload() {
	const msg = $("uploadMsg");
	msg.className = "muted";
	if (!state.files.length) { msg.textContent = "Add at least one download file."; msg.className = "msg-err"; return; }
	if (!state.design) { msg.textContent = "Add a preview image so the listing photos can be made."; msg.className = "msg-err"; return; }
	const chosen = [...state.mockups].sort((a, b) => a.order - b.order).filter((m) => m.on);
	if (!chosen.length) { msg.textContent = "Tick at least one listing photo."; msg.className = "msg-err"; return; }

	const btn = $("uploadBtn");
	btn.disabled = true;
	const bar = $("progress");
	bar.classList.remove("hidden");
	const fill = bar.firstElementChild;

	try {
		msg.textContent = "Making full-size photos…";
		const blobs = [];
		for (const m of chosen) blobs.push({ m, blob: await toBlob(renderFull(m)) });
		const preview = await toBlob(previewCanvas(), 0.85);

		const total = state.files.reduce((a, f) => a + f.size, 0) + blobs.reduce((a, b) => a + b.blob.size, 0) + preview.size;
		let done = 0;
		const step = (base) => (loaded) => { fill.style.width = `${Math.min(100, ((base + loaded) / total) * 100)}%`; };

		const files = [];
		for (const [i, f] of state.files.entries()) {
			msg.textContent = `Uploading ${f.name}…`;
			const r = await put(`/file/${i}?name=${encodeURIComponent(f.name)}`, f, f.type, step(done));
			done += f.size;
			files.push({ key: r.key, name: f.name });
		}
		const mockups = [];
		for (const [i, { m, blob }] of blobs.entries()) {
			msg.textContent = `Uploading photo ${i + 1} of ${blobs.length}…`;
			const r = await put(`/mockup/${i}`, blob, "image/jpeg", step(done));
			done += blob.size;
			mockups.push({ key: r.key, label: m.label });
		}
		const pr = await put(`/preview/0`, preview, "image/jpeg", step(done));
		fill.style.width = "100%";

		const res = await fetch(api("/finish"), {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ files, mockups, preview: { key: pr.key }, notes: $("notes").value }),
		});
		const j = await res.json();
		if (!res.ok) throw new Error(j.error || "Couldn't finish the upload");
		msg.className = "msg-ok";
		msg.textContent = "All done. Go back to Claude and say your files are uploaded.";
		btn.textContent = "Upload again";
	} catch (e) {
		msg.className = "msg-err";
		msg.textContent = e.message;
	} finally {
		btn.disabled = false;
	}
}

function debounce(fn, ms) {
	let t;
	return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

start();
