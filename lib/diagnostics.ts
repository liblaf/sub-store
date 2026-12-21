import { HTTPError, NetworkError, TimeoutError } from "ky";
import YAML from "yaml";
import type { ZodIssue, ZodType } from "zod";

/**
 * Only use fixed text, schema constants and non-sensitive positions in these
 * messages.
 */
export class DiagnosticError extends Error {}

const systemErrors = new Map([
  ["ENOENT", "File or directory not found"],
  ["ENOTDIR", "A path component is not a directory"],
  ["EISDIR", "Expected a file but found a directory"],
  ["EACCES", "Permission denied"],
  ["EPERM", "Operation not permitted"],
  ["ELOOP", "Cannot follow a symbolic link"],
  ["EROFS", "Read-only file system"],
  ["ENOSPC", "No space left on device"],
  ["ENOTFOUND", "DNS lookup failed"],
  ["EAI_AGAIN", "Temporary DNS failure"],
  ["ECONNREFUSED", "Connection refused"],
  ["ECONNRESET", "Connection reset"],
  ["ETIMEDOUT", "Connection timed out"],
  ["ENETUNREACH", "Network unreachable"],
  [
    "UnexpectedRedirect",
    "Redirect refused. Use the final origin in publish.base-url",
  ],
]);

/**
 * Raw messages, stacks and causes can contain complete subscriptions or
 * credentials.
 */
export function describeError(error: unknown): string {
  if (error instanceof DiagnosticError) return error.message;
  if (error instanceof HTTPError) return `HTTP ${error.response.status}.`;
  if (
    error instanceof TimeoutError ||
    (error instanceof DOMException && error.name === "TimeoutError")
  ) {
    return "Request timed out.";
  }
  const cause = error instanceof NetworkError ? error.cause : error;
  if (
    cause instanceof Error &&
    "code" in cause &&
    typeof cause.code === "string"
  ) {
    const reason = systemErrors.get(cause.code);
    if (reason) return `${reason} (${cause.code}).`;
  }
  if (error instanceof NetworkError) return "Network request failed.";
  return "Unexpected error. Details withheld to protect credentials.";
}

/**
 * Suppress parser warnings containing source snippets while still rejecting
 * invalid YAML.
 */
export function parseYaml(text: string, options?: { merge: boolean }): unknown {
  try {
    return YAML.parse(text, { ...options, logLevel: "error" });
  } catch (error) {
    if (error instanceof YAML.YAMLParseError) {
      const start = error.linePos?.[0];
      const location = start
        ? ` at line ${start.line}, column ${start.col}`
        : "";
      throw new DiagnosticError(`Invalid YAML${location} (${error.code}).`);
    }
    if (error instanceof ReferenceError) {
      throw new DiagnosticError(
        "Invalid YAML alias. Check anchor order and alias expansion limits.",
      );
    }
    throw new DiagnosticError(
      "Failed to decode YAML. Check the document structure and merge keys.",
    );
  }
}

export async function withContext<T>(
  context: string,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw new DiagnosticError(`${context} ${describeError(error)}`);
  }
}

/**
 * Paths in records include user-supplied provider and header names. Use their
 * positions.
 */
function fieldPath(path: PropertyKey[], input: unknown): string {
  let field = "";
  for (const [i, key] of path.entries()) {
    if (typeof key === "number") field += `[${key}]`;
    else if (
      (i === 1 &&
        (path[0] === "proxy-providers" || path[0] === "rule-providers")) ||
      (i === 3 && path[0] === "proxy-providers" && path[2] === "headers")
    ) {
      field += `[${Object.keys(input as object).indexOf(String(key))}]`;
    } else {
      field += (field ? "." : "") + String(key);
    }
    input = (input as Record<PropertyKey, unknown>)[key];
  }
  return field;
}

function expectation(issue: ZodIssue): string {
  const key = issue.path.at(-1);
  switch (issue.code) {
    case "invalid_type":
      if (issue.path.length === 1 && key === "publish")
        return "Add a [publish] section with a token.";
      return `Expected ${issue.expected}.`;
    case "invalid_value":
      if (issue.values.length === 1)
        return `Expected ${String(issue.values[0])}.`;
      return `Expected one of ${issue.values.join(", ")}.`;
    case "invalid_format":
      return issue.format === "url"
        ? "Expected a valid URL."
        : "Check the field format.";
    case "invalid_union":
      if (issue.path[2] === "headers")
        return "Expected a string or array of strings.";
      if (key === "expected-status") return "Expected a number or string.";
      if (key === "id")
        return "Expected a 20-character Crockford Base32 ID or UUID.";
      break;
    case "too_small":
      return issue.origin === "string"
        ? "Expected a non-empty string."
        : "Expected a positive number.";
    case "invalid_key":
      return "Provider names must be non-empty and cannot start with $.";
    case "unrecognized_keys":
      return "Remove unrecognized options.";
    case "custom":
      if (key === "__sub-store")
        return "Use only __sub-store, without the legacy sub-store key.";
      if (key === "metadata")
        return "Artifact metadata exceeds the 1 KiB limit.";
      if (key === "filter" || key === "exclude-filter" || key === "pattern") {
        return "Invalid regular expression.";
      }
  }
  return "Check the field format.";
}

/**
 * Never print Zod's raw issues, which can contain input values and unrecognized
 * keys.
 */
export function parseSchema<T>(
  schema: ZodType<T>,
  input: unknown,
  source: string,
): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const issues = result.error.issues;
  const messages = issues.slice(0, 3).map((issue) => {
    const field = fieldPath(issue.path, input);
    return `Invalid ${field ? `${field} in ` : ""}${source}. ${expectation(issue)}`;
  });
  if (issues.length > messages.length)
    messages.push(`Showing ${messages.length} of ${issues.length} errors.`);
  throw new DiagnosticError(messages.join("\n  "));
}
