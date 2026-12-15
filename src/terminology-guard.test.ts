/**
 * Terminology guard (handoff api-v1-to-zooza-mcp-20261215-001, api-v1 spec API-20261215-001).
 *
 * Zooza code has ONE word for a make-up session: `replacement` — the word the schema uses
 * (`attendance.replacement_for`, `courses.allow_replacements`, `credits.type = 'replacement'`).
 * "make-up" / "makeup" are aliases: fine in comments, prose strings (tool descriptions,
 * labels) and terminology alias lists, never in identifiers, ids, keys or wire values.
 *
 * How it tells code from prose:
 * - `.ts` files are tokenised with the TypeScript scanner. Comments are skipped. Every
 *   identifier is checked for any make-up spelling. String and template literals are
 *   checked only for code-shaped spellings (snake_case, camelCase, kebab ids such as
 *   `make-up-session`), so "make-up sessions" in a description passes and
 *   `'makeup_sessions'` fails.
 * - `terminology.yml` is checked line by line for code-shaped spellings; the free-text
 *   alias lists and definitions contain only prose forms, and `id:` values get the
 *   identifier rule.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..");
const SCAN_DIRS = ["src", "scripts"];
const SELF = relative(ROOT, __filename);

/** Any spelling of the alias, case-insensitive: makeup, make_up, make-up, MakeUp… */
const ANY_ALIAS = /make[-_]?ups?/i;

/** Alias spellings that only code uses: joined to an identifier character by `_`,
 *  camelCase, or a kebab id (`make-up-session`, `transferred-make-up`). */
const CODE_SHAPED = [
  /make_ups?/i, // snake: make_up
  /[a-z0-9]_?make-?ups?/i, // glued on the left: with_makeup, withMakeups, transferred-make-up
  /make-?ups?_/i, // snake on the right: makeup_sessions
  /make-?ups?[A-Z0-9]/, // camel on the right: makeupSessions
  /[a-z]Make-?[Uu]ps?/, // camel inside: withMakeUp
  /make-?[Uu]p[A-Z]/, // makeUp…
  /make-ups?-[a-z]/i, // kebab id: make-up-session
];

function isCodeShaped(text: string): boolean {
  return CODE_SHAPED.some((re) => re.test(text));
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith(".ts")) out.push(p);
  }
  return out;
}

function scanTs(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, /*skipTrivia*/ true, ts.LanguageVariant.Standard, text);
  const hits: string[] = [];
  const lineOf = (pos: number) => text.slice(0, pos).split("\n").length;
  // Brace stack: "t" marks a `${` opened by a template, "b" an ordinary `{`.
  const braces: ("t" | "b")[] = [];
  let kind = scanner.scan();
  while (kind !== ts.SyntaxKind.EndOfFileToken) {
    if (kind === ts.SyntaxKind.CloseBraceToken && braces.pop() === "t") {
      kind = scanner.reScanTemplateToken(false); // TemplateMiddle or TemplateTail
    }
    if (kind === ts.SyntaxKind.SlashToken || kind === ts.SyntaxKind.SlashEqualsToken) {
      kind = scanner.reScanSlashToken(); // regex literal where one can start
    }
    if (kind === ts.SyntaxKind.OpenBraceToken) braces.push("b");
    if (kind === ts.SyntaxKind.TemplateHead || kind === ts.SyntaxKind.TemplateMiddle) braces.push("t");

    const tokenText = scanner.getTokenText();
    const start = scanner.getTokenStart();
    const where = () => `${relative(ROOT, file)}:${lineOf(start)}`;
    if (kind === ts.SyntaxKind.Identifier || kind === ts.SyntaxKind.PrivateIdentifier) {
      if (ANY_ALIAS.test(tokenText)) hits.push(`${where()} identifier ${tokenText}`);
    } else if (
      kind === ts.SyntaxKind.StringLiteral ||
      kind === ts.SyntaxKind.NoSubstitutionTemplateLiteral ||
      kind === ts.SyntaxKind.TemplateHead ||
      kind === ts.SyntaxKind.TemplateMiddle ||
      kind === ts.SyntaxKind.TemplateTail
    ) {
      if (isCodeShaped(scanner.getTokenValue())) hits.push(`${where()} value ${tokenText.slice(0, 80)}`);
    }
    kind = scanner.scan();
  }
  return hits;
}

function scanTerminologyYaml(): string[] {
  const file = join(ROOT, "src/terminology/terminology.yml");
  const hits: string[] = [];
  readFileSync(file, "utf8")
    .split("\n")
    .forEach((line, i) => {
      if (line.trimStart().startsWith("#")) return;
      const id = /^\s*-?\s*id:\s*"?([^"\s]+)/.exec(line);
      if ((id && ANY_ALIAS.test(id[1])) || isCodeShaped(line)) {
        hits.push(`src/terminology/terminology.yml:${i + 1} ${line.trim().slice(0, 80)}`);
      }
    });
  return hits;
}

describe("terminology guard: no make-up spelling in code", () => {
  it("flags code-shaped spellings and lets prose through", () => {
    for (const bad of ["makeup_sessions", "make_up", "withMakeups", "makeUpCount", "make-up-session"]) {
      expect(isCodeShaped(bad), bad).toBe(true);
    }
    for (const ok of ["Allow make-up sessions", "unused make-ups", "make up a missed session", "makeup", "make-up"]) {
      expect(isCodeShaped(ok), ok).toBe(false);
    }
  });

  it("finds none in src/ and scripts/", () => {
    const files = SCAN_DIRS.flatMap((d) => walk(join(ROOT, d))).filter((f) => relative(ROOT, f) !== SELF);
    const hits = [...files.flatMap(scanTs), ...scanTerminologyYaml()];
    expect(hits, "Use `replacement` in code; make-up is prose-only (handoff api-v1-to-zooza-mcp-20261215-001)").toEqual([]);
  }, 30_000); // tokenises every .ts file, incl. the large compiled terminology
});
