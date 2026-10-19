// Upload page: collects the download files, renders listing mockups from the design in the
// browser, and sends everything to the worker. The token in the URL hash authorizes it.

const W = 3000;
const H = 2250; // Etsy's recommended 4:3 listing photo
const THUMB = 0.4; // preview scale

const $ = (id) => document.getElementById(id);
const token = decodeURIComponent(location.hash.slice(1));
const api = (path) => `/api/upload/${encodeURIComponent(token)}${path}`;

const state = {
	files: [], // File[]
	design: null, // ImageBitmap | HTMLCanvasElement
	designIndex: -1,
	previewFile: null,
	limits: { maxFiles: 5, maxFileBytes: 20 * 1024 * 1024 },
	mockups: [], // {id, label, on, canvas}
};

const fmtSize = (b) => (b > 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const ext = (name) => (name.split(".").pop() || "").toUpperCase();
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
	const prev = sel.value;
	sel.innerHTML = "";
	for (const [f, i] of renderable) {
		const o = document.createElement("option");
		o.value = String(i);
		o.textContent = f.name;
		sel.append(o);
	}
	if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
	$("designPick").classList.toggle("hidden", renderable.length === 0);
	$("previewPick").classList.toggle("hidden", !(state.files.length && renderable.length === 0));

	if (!$("included").dataset.touched) {
		$("included").value = defaultIncluded();
	}
	$("included").oninput = () => { $("included").dataset.touched = "1"; };
}

function defaultIncluded() {
	if (!state.files.length) return "";
	const lines = state.files.map((f) => `${f.name.replace(/\.[^.]+$/, "")} (${ext(f.name)})`);
	return lines.join("\n");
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

async function loadDesign() {
	const sel = $("designSelect");
	let file = null;
	if (!$("designPick").classList.contains("hidden") && sel.value !== "") file = state.files[Number(sel.value)];
	else if (state.previewFile) file = state.previewFile;
	const isPdf = file && (file.type === "application/pdf" || /\.pdf$/i.test(file.name));
	$("pageRow").classList.toggle("hidden", !isPdf);

	if (!file) {
		state.design = null;
		$("mockSection").classList.add("hidden");
		$("finishSection").classList.toggle("hidden", !state.files.length || !$("previewPick").classList.contains("hidden"));
		return;
	}
	try {
		state.design = await fileToDesign(file, Number($("pdfPage").value) || 1);
	} catch (e) {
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

const MOCKUPS = [
	{ id: "wall", label: "Framed on a wall", draw: drawWall },
	{ id: "desk", label: "Printed on a desk", draw: drawDesk },
	{ id: "tablet", label: "On a tablet", draw: drawTablet },
	{ id: "included", label: "What's included", draw: drawIncluded },
	{ id: "plain", label: "Full design", draw: drawPlain },
];

function initMockups() {
	if (state.mockups.length) return;
	state.mockups = MOCKUPS.map((m, i) => ({ ...m, on: m.id !== "tablet", canvas: null, order: i }));
}

// Your own photos: cropped to fill the 4:3 frame, then treated like any other listing photo.
function drawOwn(ctx, img) {
	const sc = Math.max(W / img.width, H / img.height);
	const w = img.width * sc, h = img.height * sc;
	ctx.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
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

// Drawing helpers (all in 3000×2250 space)

function fit(dw, dh, bw, bh) {
	const s = Math.min(bw / dw, bh / dh);
	return { w: dw * s, h: dh * s };
}

function shadow(ctx, blur, y, alpha = 0.25) {
	ctx.shadowColor = `rgba(0,0,0,${alpha})`;
	ctx.shadowBlur = blur;
	ctx.shadowOffsetX = 0;
	ctx.shadowOffsetY = y;
}
function noShadow(ctx) { ctx.shadowColor = "transparent"; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0; }

function rrect(ctx, x, y, w, h, r) {
	ctx.beginPath();
	ctx.roundRect(x, y, w, h, r);
}

let grainCache;
function grain(ctx, alpha) {
	if (!grainCache) {
		const g = document.createElement("canvas");
		g.width = g.height = 256;
		const gx = g.getContext("2d");
		const d = gx.createImageData(256, 256);
		for (let i = 0; i < d.data.length; i += 4) {
			const v = Math.random() * 255;
			d.data[i] = d.data[i + 1] = d.data[i + 2] = v;
			d.data[i + 3] = 255;
		}
		gx.putImageData(d, 0, 0);
		grainCache = g;
	}
	ctx.save();
	ctx.globalAlpha = alpha;
	ctx.globalCompositeOperation = "overlay";
	ctx.fillStyle = ctx.createPattern(grainCache, "repeat");
	ctx.fillRect(0, 0, W, H);
	ctx.restore();
}

function drawWall(ctx, d) {
	// Wall
	const g = ctx.createLinearGradient(0, 0, 0, H);
	g.addColorStop(0, "#efe9e1");
	g.addColorStop(1, "#e2d9cc");
	ctx.fillStyle = g;
	ctx.fillRect(0, 0, W, H);
	const light = ctx.createRadialGradient(W * 0.25, -200, 100, W * 0.25, -200, W * 1.1);
	light.addColorStop(0, "rgba(255,255,255,0.45)");
	light.addColorStop(1, "rgba(255,255,255,0)");
	ctx.fillStyle = light;
	ctx.fillRect(0, 0, W, H);
	grain(ctx, 0.06);

	// Shelf / console top
	const shelfY = H * 0.86;
	ctx.fillStyle = "#b99772";
	ctx.fillRect(0, shelfY, W, 40);
	ctx.fillStyle = "#a88461";
	ctx.fillRect(0, shelfY + 40, W, H - shelfY);

	// Frame
	const mat = 110, border = 38;
	const inner = fit(d.width, d.height, 1500 - 2 * (mat + border), 1560 - 2 * (mat + border));
	const fw = inner.w + 2 * (mat + border);
	const fh = inner.h + 2 * (mat + border);
	const fx = (W - fw) / 2 - 150;
	const fy = shelfY - fh - 150;
	shadow(ctx, 70, 34, 0.3);
	ctx.fillStyle = "#2a2622";
	ctx.fillRect(fx, fy, fw, fh);
	noShadow(ctx);
	ctx.strokeStyle = "rgba(255,255,255,0.12)";
	ctx.lineWidth = 4;
	ctx.strokeRect(fx + 6, fy + 6, fw - 12, fh - 12);
	ctx.fillStyle = "#fbfaf7";
	ctx.fillRect(fx + border, fy + border, fw - 2 * border, fh - 2 * border);
	const ax = fx + border + mat, ay = fy + border + mat;
	ctx.drawImage(d, ax, ay, inner.w, inner.h);
	ctx.strokeStyle = "rgba(0,0,0,0.12)";
	ctx.lineWidth = 3;
	ctx.strokeRect(ax, ay, inner.w, inner.h);
	// Mat bevel shadow
	const bevel = ctx.createLinearGradient(0, fy + border, 0, fy + border + 30);
	bevel.addColorStop(0, "rgba(0,0,0,0.12)");
	bevel.addColorStop(1, "rgba(0,0,0,0)");
	ctx.fillStyle = bevel;
	ctx.fillRect(fx + border, fy + border, fw - 2 * border, 30);

	// Vase with stems
	const vx = fx + fw + 360, vy = shelfY;
	ctx.strokeStyle = "#6f7f5f";
	ctx.lineWidth = 9;
	ctx.fillStyle = "#8a9a78";
	const stems = [[-160, -900, -40], [60, -1050, 30], [220, -820, 90]];
	for (const [dx, dy, lean] of stems) {
		ctx.beginPath();
		ctx.moveTo(vx, vy - 300);
		ctx.quadraticCurveTo(vx + lean, vy - 300 + dy / 2, vx + dx, vy - 300 + dy);
		ctx.stroke();
		for (let t = 0.25; t <= 1; t += 0.12) {
			const px = vx + (dx) * t + lean * (1 - t) * t * 2;
			const py = vy - 300 + dy * t;
			for (const side of [-1, 1]) {
				ctx.save();
				ctx.translate(px, py);
				ctx.rotate(side * 0.9);
				ctx.beginPath();
				ctx.ellipse(side * 40, 0, 46, 32, 0, 0, Math.PI * 2);
				ctx.fill();
				ctx.restore();
			}
		}
	}
	shadow(ctx, 40, 18, 0.22);
	const vg = ctx.createLinearGradient(vx - 150, 0, vx + 150, 0);
	vg.addColorStop(0, "#d9cfc2");
	vg.addColorStop(0.5, "#f1ebe3");
	vg.addColorStop(1, "#cdbfae");
	ctx.fillStyle = vg;
	ctx.beginPath();
	ctx.moveTo(vx - 70, vy - 330);
	ctx.bezierCurveTo(vx - 70, vy - 250, vx - 190, vy - 200, vx - 170, vy - 90);
	ctx.quadraticCurveTo(vx - 150, vy, vx, vy);
	ctx.quadraticCurveTo(vx + 150, vy, vx + 170, vy - 90);
	ctx.bezierCurveTo(vx + 190, vy - 200, vx + 70, vy - 250, vx + 70, vy - 330);
	ctx.closePath();
	ctx.fill();
	noShadow(ctx);
}

function drawDesk(ctx, d) {
	ctx.fillStyle = "#e8e2d8";
	ctx.fillRect(0, 0, W, H);
	grain(ctx, 0.1);
	// Linen weave hint
	ctx.save();
	ctx.globalAlpha = 0.05;
	ctx.strokeStyle = "#6b5b48";
	ctx.lineWidth = 2;
	for (let y = 0; y < H; y += 14) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
	ctx.restore();

	// Coffee cup, top-left
	shadow(ctx, 50, 20, 0.2);
	ctx.fillStyle = "#f7f4ef";
	ctx.beginPath(); ctx.arc(260, 300, 300, 0, Math.PI * 2); ctx.fill();
	noShadow(ctx);
	ctx.fillStyle = "#fdfbf8";
	ctx.beginPath(); ctx.arc(260, 300, 190, 0, Math.PI * 2); ctx.fill();
	ctx.fillStyle = "#6b4630";
	ctx.beginPath(); ctx.arc(260, 300, 160, 0, Math.PI * 2); ctx.fill();

	// Paper
	const p = fit(d.width, d.height, 1700, 1900);
	ctx.save();
	ctx.translate(W / 2 + 60, H / 2 + 20);
	ctx.rotate(-0.045);
	shadow(ctx, 60, 26, 0.24);
	ctx.fillStyle = "#fff";
	ctx.fillRect(-p.w / 2 - 20, -p.h / 2 - 20, p.w + 40, p.h + 40);
	noShadow(ctx);
	ctx.drawImage(d, -p.w / 2, -p.h / 2, p.w, p.h);
	ctx.restore();

	// Pencil, right side
	ctx.save();
	ctx.translate(W - 420, H - 520);
	ctx.rotate(-0.55);
	shadow(ctx, 20, 12, 0.25);
	ctx.fillStyle = "#e0b64a";
	ctx.fillRect(-520, -26, 900, 52);
	noShadow(ctx);
	ctx.fillStyle = "#c79a33";
	ctx.fillRect(-520, 8, 900, 18);
	ctx.fillStyle = "#e8cfae";
	ctx.beginPath(); ctx.moveTo(380, -26); ctx.lineTo(500, 0); ctx.lineTo(380, 26); ctx.fill();
	ctx.fillStyle = "#333";
	ctx.beginPath(); ctx.moveTo(470, -7); ctx.lineTo(500, 0); ctx.lineTo(470, 7); ctx.fill();
	ctx.fillStyle = "#b9b9b9";
	ctx.fillRect(-580, -26, 60, 52);
	ctx.fillStyle = "#e28a8a";
	ctx.fillRect(-660, -26, 80, 52);
	ctx.restore();
}

function drawTablet(ctx, d) {
	const g = ctx.createLinearGradient(0, 0, W, H);
	g.addColorStop(0, "#dfe5da");
	g.addColorStop(1, "#c9d3c3");
	ctx.fillStyle = g;
	ctx.fillRect(0, 0, W, H);
	grain(ctx, 0.05);

	const portrait = d.height >= d.width;
	const tw = portrait ? 1480 : 2300;
	const th = portrait ? 1980 : 1640;
	const tx = (W - tw) / 2, ty = (H - th) / 2;
	shadow(ctx, 90, 40, 0.3);
	ctx.fillStyle = "#1c1c1e";
	rrect(ctx, tx, ty, tw, th, 90);
	ctx.fill();
	noShadow(ctx);
	const bz = 56;
	ctx.fillStyle = "#fff";
	rrect(ctx, tx + bz, ty + bz, tw - 2 * bz, th - 2 * bz, 40);
	ctx.fill();
	ctx.save();
	rrect(ctx, tx + bz, ty + bz, tw - 2 * bz, th - 2 * bz, 40);
	ctx.clip();
	const s = fit(d.width, d.height, tw - 2 * bz, th - 2 * bz);
	ctx.drawImage(d, tx + (tw - s.w) / 2, ty + (th - s.h) / 2, s.w, s.h);
	// Glass sheen
	const sheen = ctx.createLinearGradient(tx, ty, tx + tw, ty + th);
	sheen.addColorStop(0, "rgba(255,255,255,0.10)");
	sheen.addColorStop(0.45, "rgba(255,255,255,0)");
	ctx.fillStyle = sheen;
	ctx.fillRect(tx, ty, tw, th);
	ctx.restore();

	// Stylus
	ctx.save();
	ctx.translate(tx + tw + 150, H / 2);
	ctx.rotate(0.05);
	shadow(ctx, 24, 14, 0.25);
	ctx.fillStyle = "#f5f5f3";
	rrect(ctx, -24, -800, 48, 1500, 24);
	ctx.fill();
	noShadow(ctx);
	ctx.restore();
}

function wrapText(ctx, text, maxW) {
	const words = text.split(/\s+/);
	const lines = [];
	let cur = "";
	for (const w of words) {
		const t = cur ? `${cur} ${w}` : w;
		if (ctx.measureText(t).width > maxW && cur) { lines.push(cur); cur = w; } else cur = t;
	}
	if (cur) lines.push(cur);
	return lines;
}

function drawIncluded(ctx, d, o) {
	ctx.fillStyle = "#f7f2ea";
	ctx.fillRect(0, 0, W, H);
	grain(ctx, 0.05);
	ctx.fillStyle = o.accent;
	ctx.fillRect(0, 0, W, 34);

	// Design card, left
	const s = fit(d.width, d.height, 1200, 1700);
	const cx = 180 + (1300 - s.w) / 2, cy = (H - s.h) / 2 + 40;
	shadow(ctx, 60, 26, 0.22);
	ctx.fillStyle = "#fff";
	ctx.fillRect(cx - 24, cy - 24, s.w + 48, s.h + 48);
	noShadow(ctx);
	ctx.drawImage(d, cx, cy, s.w, s.h);

	// Text, right
	const x = 1640, maxW = W - x - 180;
	let y = 400;
	ctx.font = "700 60px system-ui, -apple-system, sans-serif";
	const pill = "INSTANT DOWNLOAD";
	const pw = ctx.measureText(pill).width + 100;
	ctx.fillStyle = o.accent;
	rrect(ctx, x, y - 100, pw, 124, 62);
	ctx.fill();
	ctx.fillStyle = "#fff";
	ctx.textBaseline = "middle";
	ctx.fillText(pill, x + 50, y - 38);
	ctx.textBaseline = "alphabetic";

	y += 190;
	ctx.fillStyle = "#2b2622";
	ctx.font = "600 136px Georgia, 'Times New Roman', serif";
	const title = o.name || "What's included";
	for (const line of wrapText(ctx, title, maxW).slice(0, 3)) { ctx.fillText(line, x, y); y += 150; }

	y += 50;
	ctx.font = "400 76px system-ui, -apple-system, sans-serif";
	const items = o.included.length ? o.included : ["Digital file(s)"];
	for (const item of items.slice(0, 9)) {
		const lines = wrapText(ctx, item, maxW - 80).slice(0, 2);
		ctx.fillStyle = o.accent;
		ctx.beginPath(); ctx.arc(x + 20, y - 22, 14, 0, Math.PI * 2); ctx.fill();
		ctx.fillStyle = "#3b352f";
		for (const l of lines) { ctx.fillText(l, x + 70, y); y += 94; }
		y += 16;
		if (y > H - 300) break;
	}

	ctx.fillStyle = "#8a8076";
	ctx.font = "italic 54px Georgia, serif";
	ctx.fillText("Digital product · no physical item will be shipped", x, H - 170);
}

function drawPlain(ctx, d, o) {
	ctx.fillStyle = "#eeebe6";
	ctx.fillRect(0, 0, W, H);
	grain(ctx, 0.04);
	const s = fit(d.width, d.height, W - 500, H - 420);
	const x = (W - s.w) / 2, y = (H - s.h) / 2 + 40;
	shadow(ctx, 60, 24, 0.2);
	ctx.fillStyle = "#fff";
	ctx.fillRect(x, y, s.w, s.h);
	noShadow(ctx);
	ctx.drawImage(d, x, y, s.w, s.h);
	ctx.fillStyle = o.accent;
	ctx.font = "700 52px system-ui, -apple-system, sans-serif";
	const label = "DIGITAL DOWNLOAD";
	const tw = ctx.measureText(label).width;
	rrect(ctx, 110, 90, tw + 96, 104, 52);
	ctx.fill();
	ctx.fillStyle = "#fff";
	ctx.textBaseline = "middle";
	ctx.fillText(label, 158, 143);
	ctx.textBaseline = "alphabetic";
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
