// Charts for the conversation, drawn from values the assistant gives: bars for comparing things, a line for change over
// time. Every value is written out, so nothing depends on reading a color or an axis, and the same content goes out as
// words for a screen reader. Anything else the assistant wants to show it draws itself, as its own SVG.

const INK = "#1b1f24", SOFT = "#5b6570", BAR = "#0072b2", WIDE = 330;
const escape = (text) => String(text ?? "").replace(/[&<>"]/g, (one) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[one]);
const short = (text, most) => (String(text).length > most ? `${String(text).slice(0, most - 1)}…` : String(text));
const said = (value) => value.toLocaleString("en-US", { maximumFractionDigits: Math.abs(value) < 10 ? 2 : 1 });

/** { kind: "bars" | "line", values: [{ label, value }], unit } as { svg, text }. */
export function chart({ kind = "bars", values, unit = "" }) {
  const rows = (values ?? []).map(({ label, value }) => ({ label: String(label ?? ""), value: Number(value) })).filter((row) => Number.isFinite(row.value));
  if (!rows.length) throw new Error("A chart needs values, each with a label and a number.");
  if (rows.length > (kind === "line" ? 400 : 30)) throw new Error(`That is ${rows.length} values; a ${kind === "line" ? "line has room for 400" : "bar chart has room for 30"}. Group them or keep the largest.`);
  const text = `${rows.slice(0, 30).map((row) => `${row.label}: ${said(row.value)}${unit ? ` ${unit}` : ""}`).join("; ")}${rows.length > 30 ? `; and ${rows.length - 30} more` : ""}.`;
  const low = Math.min(0, ...rows.map((row) => row.value)), high = Math.max(0, ...rows.map((row) => row.value)), span = high - low || 1;
  const head = (height) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDE} ${height}" font-family="system-ui, sans-serif" font-size="12" fill="${INK}"><rect width="${WIDE}" height="${height}" fill="#ffffff"/>`;
  if (kind === "line") {
    const height = 190, left = 14, right = WIDE - 14, top = 26, bottom = 150, least = Math.min(...rows.map((row) => row.value)), most = Math.max(...rows.map((row) => row.value)), range = most - least || 1;
    const spots = rows.map((row, at) => [left + ((right - left) * at) / Math.max(1, rows.length - 1), bottom - ((row.value - least) / range) * (bottom - top)]);
    const mark = (at, above) => `<circle cx="${spots[at][0].toFixed(1)}" cy="${spots[at][1].toFixed(1)}" r="4" fill="${BAR}"/><text x="${Math.min(right, Math.max(left, spots[at][0])).toFixed(1)}" y="${(spots[at][1] + (above ? -9 : 17)).toFixed(1)}" text-anchor="${spots[at][0] < 60 ? "start" : spots[at][0] > WIDE - 60 ? "end" : "middle"}" font-weight="600">${escape(said(rows[at].value))}</text>`;
    const top1 = rows.findIndex((row) => row.value === most), low1 = rows.findIndex((row) => row.value === least);
    return { text, svg: `${head(height)}<line x1="${left}" x2="${right}" y1="${bottom}" y2="${bottom}" stroke="${SOFT}" stroke-width="1"/><polyline fill="none" stroke="${BAR}" stroke-width="2.5" stroke-linejoin="round" points="${spots.map((spot) => spot.map((one) => one.toFixed(1)).join(",")).join(" ")}"/>${mark(top1, true)}${low1 !== top1 ? mark(low1, false) : ""}<text x="${left}" y="${height - 14}" fill="${SOFT}">${escape(short(rows[0].label, 22))}</text><text x="${right}" y="${height - 14}" fill="${SOFT}" text-anchor="end">${escape(short(rows.at(-1).label, 22))}</text>${unit ? `<text x="${left}" y="13" fill="${SOFT}">${escape(unit)}</text>` : ""}</svg>` };
  }
  // Names above their bars, so a long one never pushes a bar off the card.
  const each = 34, start = unit ? 20 : 6, height = start + rows.length * each + 6, left = 12, room = WIDE - 24 - 70;
  const zero = left + ((0 - low) / span) * room;
  const bars = rows.map((row, at) => {
    const y = start + at * each, width = Math.max(1.5, (Math.abs(row.value) / span) * room), x = row.value < 0 ? zero - width : zero;
    return `<text x="${left}" y="${y + 11}">${escape(short(row.label, 44))}</text><rect x="${x.toFixed(1)}" y="${y + 15}" width="${width.toFixed(1)}" height="12" rx="2" fill="${BAR}"/><text x="${((row.value < 0 ? zero : x + width) + 6).toFixed(1)}" y="${y + 25}" font-weight="600">${escape(said(row.value))}</text>`;
  });
  return { text, svg: `${head(height)}${unit ? `<text x="${left}" y="13" fill="${SOFT}">${escape(unit)}</text>` : ""}${bars.join("")}</svg>` };
}
