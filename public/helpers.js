// Pure helpers, kept free of the DOM so they can be tested.

export const fmtSize = (b) =>
	b > 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`;

export const ext = (name) => (name.split(".").pop() || "").toUpperCase();

/** "My_Coloring_Book.pdf" -> "My Coloring Book (PDF)" */
export const describeFile = (name) => `${name.replace(/\.[^.]+$/, "").replace(/_+/g, " ").trim()} (${ext(name)})`;

/** Splits text into lines no wider than maxW, breaking inside a word only if it can't fit on its own line. */
export function wrapText(ctx, text, maxW) {
	const fits = (t) => ctx.measureText(t).width <= maxW;
	const lines = [];
	let cur = "";
	for (let word of text.split(/\s+/).filter(Boolean)) {
		const joined = cur ? `${cur} ${word}` : word;
		if (fits(joined)) {
			cur = joined;
			continue;
		}
		if (cur) lines.push(cur);
		while (word.length > 1 && !fits(word)) {
			let n = word.length - 1;
			while (n > 1 && !fits(word.slice(0, n))) n--;
			lines.push(word.slice(0, n));
			word = word.slice(n);
		}
		cur = word;
	}
	if (cur) lines.push(cur);
	return lines;
}
