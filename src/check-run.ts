import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

export interface RunFinding {
  /** Relative to the night's folder. */
  file: string;
  line: number;
  problem: string;
}

export interface CheckRunResult {
  scanned: number;
  findings: RunFinding[];
}

/** Token-like shapes. The problem text names the kind only, never the matched text. */
const PATTERNS: { name: string; pattern: RegExp }[] = [
  { name: "Anthropic key (sk-ant-)", pattern: /sk-ant-[A-Za-z0-9_-]{8,}/ },
  { name: "OpenAI-style key (sk-)", pattern: /\bsk-[A-Za-z0-9]{20,}/ },
  { name: "GitHub token (ghp_)", pattern: /\bghp_[A-Za-z0-9]{20,}/ },
  { name: "GitHub token (github_pat_)", pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}/ },
  { name: "SonarQube token (sqp_)", pattern: /\bsqp_[A-Za-z0-9]{20,}/ },
  { name: "SonarQube token (squ_)", pattern: /\bsqu_[A-Za-z0-9]{20,}/ },
  { name: "AWS access key (AKIA)", pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "private key block", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
];

const SECRET_ENV = ["SONARQUBE_TOKEN", "ANTHROPIC_API_KEY", "OPENAI_API_KEY"] as const;
const ENCRYPTED_HEADER = "omega-encrypted-store";
/** Secrets shorter than this would match by chance. */
const MIN_SECRET_LENGTH = 8;

/** The secret values in a `.env` file, as a separate object (never loaded into `process.env`). Only the watched names are kept. */
export function readSecretsFile(file: string): Record<string, string> {
  if (!existsSync(file)) {
    return {};
  }
  const found: Record<string, string> = {};
  for (const raw of readFileSync(file, "utf8").split("\n")) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(raw);
    const name = match?.[1];
    if (name === undefined || !(SECRET_ENV as readonly string[]).includes(name)) {
      continue;
    }
    let value = match?.[2] ?? "";
    const quote = value[0];
    if ((quote === '"' || quote === "'") && value.endsWith(quote) && value.length >= 2) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, "");
    }
    if (value !== "") {
      found[name] = value;
    }
  }
  return found;
}

function listFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...listFiles(path));
    } else if (entry.isFile()) {
      found.push(path);
    }
  }
  return found.sort((a, b) => a.localeCompare(b));
}

/**
 * Scans one night's folder before it is committed: token-like patterns, the values of the secret environment
 * variables (when set), and any encrypted Omega store (a header line, or an `.encrypted` marker). It reports file
 * and line only; no matched value is ever returned or printed.
 */
export function checkRun(nightDir: string, env: NodeJS.ProcessEnv = process.env): CheckRunResult {
  if (!existsSync(nightDir) || !statSync(nightDir).isDirectory()) {
    throw new Error(`No run folder at ${nightDir}`);
  }
  const secrets = SECRET_ENV.map((name) => env[name]).filter((value): value is string => value !== undefined && value.length >= MIN_SECRET_LENGTH);
  const findings: RunFinding[] = [];
  const files = listFiles(nightDir);
  for (const path of files) {
    const file = relative(nightDir, path);
    if (file.endsWith(".encrypted")) {
      findings.push({ file, line: 0, problem: "encrypted-store marker (the store beside it was saved encrypted)" });
      continue;
    }
    const lines = readFileSync(path, "utf8").split("\n");
    lines.forEach((text, index) => {
      const line = index + 1;
      if (text.startsWith(ENCRYPTED_HEADER)) {
        findings.push({ file, line, problem: "encrypted Omega store (set OMEGA_STORE_ENCRYPTION=off)" });
      }
      for (const { name, pattern } of PATTERNS) {
        if (pattern.test(text)) {
          findings.push({ file, line, problem: `looks like a ${name}` });
        }
      }
      for (const [position, secret] of secrets.entries()) {
        if (text.includes(secret)) {
          findings.push({ file, line, problem: `holds the value of ${SECRET_ENV[SECRET_ENV.findIndex((name) => env[name] === secret)] ?? `secret ${position}`}` });
        }
      }
    });
  }
  return { scanned: files.length, findings };
}
