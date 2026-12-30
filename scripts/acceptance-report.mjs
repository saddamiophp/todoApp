// Traceability check for tests/ACCEPTANCE.md (FAC-51). Fails when a referenced test file does not
// exist or a quoted test title cannot be found in the test sources; writes acceptance-report.md.
import fs from "node:fs";
import path from "node:path";

const ARROW = "\u203a"; // ›
const ELLIPSIS = "\u2026"; // …

const doc = fs.readFileSync("tests/ACCEPTANCE.md", "utf8");
const files = ["tests/integration", "tests/unit", "tests/e2e"].flatMap((d) =>
  fs.readdirSync(d).map((f) => path.join(d, f)),
);
const corpus = files
  .map((f) => fs.readFileSync(f, "utf8"))
  .join("\n")
  .toLowerCase();

const problems = [];
for (const m of doc.matchAll(/`([^`]+)`/g)) {
  const ref = m[1];
  const file = /^([\w-]+)\.(spec|test)\b/.exec(ref);
  if (file && !files.some((f) => path.basename(f).startsWith(file[1] + "."))) {
    problems.push(`missing test file: ${ref}`);
    continue;
  }
  if (!ref.includes(" ") || /^(pnpm|node|tests\/|src\/)/.test(ref) || ref.includes("(")) continue;
  const title = ref.split(ARROW).pop().split(ELLIPSIS)[0].trim().toLowerCase();
  if (title.length > 12 && !corpus.includes(title)) problems.push(`title not found: ${ref}`);
}

const reqs = [...doc.matchAll(/^### (REQ-\d+) (.*)$/gm)];
const later = (doc.match(/\*\*Later:/g) ?? []).length;
const report = [
  "# Acceptance traceability report",
  "",
  `Requirements covered: ${reqs.length}`,
  `Criteria deferred to later steps: ${later}`,
  `Unresolved references: ${problems.length}`,
  "",
  ...reqs.map((r) => `- ${r[1]} ${r[2]}`),
  ...(problems.length ? ["", "## Problems", ...problems.map((p) => `- ${p}`)] : []),
  "",
].join("\n");
fs.writeFileSync("acceptance-report.md", report);
console.log(report);
if (problems.length) process.exit(1);
