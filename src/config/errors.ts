import path from "node:path";

/** A position in a source file. Line and column are 1-based. */
export interface SourceLocation {
  file: string;
  line: number;
  col: number;
}

export type Severity = "error" | "warning";

export interface Issue extends SourceLocation {
  severity: Severity;
  message: string;
}

/** Formats an issue as `file:line:col message`, with the file relative to `cwd`. */
export function formatIssue(issue: Issue, cwd: string = process.cwd()): string {
  const rel = path.relative(cwd, issue.file) || issue.file;
  const prefix = issue.severity === "warning" ? "warning: " : "";
  return `${rel}:${issue.line}:${issue.col} ${prefix}${issue.message}`;
}

/** Thrown when a config has one or more errors. Carries every issue found, not just the first. */
export class ConfigError extends Error {
  readonly issues: Issue[];

  constructor(issues: Issue[]) {
    const errors = issues.filter((i) => i.severity === "error");
    const first = errors[0];
    super(
      first
        ? `${errors.length} config error(s); first: ${formatIssue(first)}`
        : "config has no errors",
    );
    this.name = "ConfigError";
    this.issues = issues;
  }

  get errors(): Issue[] {
    return this.issues.filter((i) => i.severity === "error");
  }
}

/** Accumulates issues so a single run can report everything that is wrong. */
export class IssueCollector {
  readonly issues: Issue[] = [];

  error(loc: SourceLocation, message: string): void {
    this.issues.push({ ...loc, severity: "error", message });
  }

  warn(loc: SourceLocation, message: string): void {
    this.issues.push({ ...loc, severity: "warning", message });
  }

  addAll(issues: readonly Issue[]): void {
    this.issues.push(...issues);
  }

  get hasErrors(): boolean {
    return this.issues.some((i) => i.severity === "error");
  }

  get warnings(): Issue[] {
    return this.issues.filter((i) => i.severity === "warning");
  }

  /** Throws a ConfigError holding every issue if any of them is an error. */
  throwIfErrors(): void {
    if (this.hasErrors) throw new ConfigError(sortIssues(this.issues));
  }
}

export function sortIssues(issues: readonly Issue[]): Issue[] {
  return [...issues].sort(
    (a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.col - b.col,
  );
}

/** Levenshtein edit distance. */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min((prev[j] ?? 0) + 1, (cur[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
    }
    prev = cur;
  }
  return prev[b.length] ?? 0;
}

/** Returns the closest candidate to `input`, or undefined if nothing is close enough. */
export function closestMatch(input: string, candidates: Iterable<string>): string | undefined {
  const needle = input.toLowerCase();
  const limit = Math.max(2, Math.floor(needle.length / 3));
  let best: string | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const d = editDistance(needle, candidate.toLowerCase());
    if (d < bestDistance) {
      best = candidate;
      bestDistance = d;
    }
  }
  return bestDistance <= limit ? best : undefined;
}

/** Appends ` (did you mean "x"?)` when a close candidate exists. */
export function didYouMean(input: string, candidates: Iterable<string>): string {
  const match = closestMatch(input, candidates);
  return match ? ` (did you mean "${match}"?)` : "";
}
