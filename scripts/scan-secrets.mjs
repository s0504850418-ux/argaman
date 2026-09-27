#!/usr/bin/env node
/**
 * A secret scan of the tracked tree and of the whole git history.
 *
 * `PRE_IMPLEMENTATION_CHECKLIST.md` section 4 keeps every credential out of
 * the repository, and `tests/unit/secret-hygiene.test.ts` holds the parts of
 * that rule that are about files: the env templates, `.gitignore`, the client
 * bundles. What it cannot see is history. A key that was committed once and
 * deleted in the next commit is still in every clone, and the only remedy is
 * rotating it — so the question "was one ever committed" has to be asked of
 * every commit, not of today's tree.
 *
 * This script asks it. It streams `git log -p --all` and looks at every added
 * line, and it reads every tracked file as it is now. What it prints is a
 * location and a type — `<commit> <file>:<line> <type>` — and never the value:
 * a scanner whose report is itself a leak would be worse than none.
 *
 *   node scripts/scan-secrets.mjs             tracked files and history
 *   node scripts/scan-secrets.mjs --tracked   tracked files only
 *   node scripts/scan-secrets.mjs --history   history only
 *   node scripts/scan-secrets.mjs --stdin     the text on stdin, one JSON line per finding
 *                                             (what the unit test drives the detectors with)
 *
 * Exit code 1 when anything classed `secret` is found, 0 otherwise. A
 * `public` finding (a publishable key, the anon key, Supabase's well-known
 * local demo keys) is listed and does not fail the run: those are designed to
 * ship to clients, and the rule is only that they are the only ones that do.
 *
 * Needs `git` and a full clone for the history half (CI checks out with
 * `fetch-depth: 0`); a shallow clone scans what it has and says so.
 */
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

/**
 * Passwords that are placeholders, not credentials.
 *
 * `postgres` is the local Supabase default and the embedded test server's; a
 * real project's database password is generated and is never one of these.
 */
const PLACEHOLDER_PASSWORDS = new Set([
  'postgres',
  'password',
  'pass',
  'pwd',
  'secret',
  'changeme',
  'example',
  'dummy',
  'test',
  'user',
]);

function isPlaceholderPassword(password) {
  if (PLACEHOLDER_PASSWORDS.has(password.toLowerCase())) return true;
  // A variable, a template slot or a mask: `${DB_PASSWORD}`, `$PASS`, `<password>`, `***`.
  if (/^[$<[{%*]/.test(password)) return true;
  if (/^x+$/i.test(password) || /^\*+$/.test(password)) return true;
  return false;
}

/**
 * Hosts that are placeholders by definition (RFC 2606 and RFC 6761): a URL
 * with credentials pointing at one of them is a test fixture, not a leak.
 */
function isReservedHost(host) {
  const name = host.toLowerCase().replace(/:\d+$/, '');
  return (
    name === 'localhost' ||
    name === '127.0.0.1' ||
    /(^|\.)example\.(com|org|net)$/.test(name) ||
    /\.(test|example|invalid|localhost)$/.test(name)
  );
}

function base64UrlJson(segment) {
  try {
    const normalised = segment.replace(/-/g, '+').replace(/_/g, '/');
    const text = Buffer.from(normalised, 'base64').toString('utf8');
    const parsed = JSON.parse(text);
    return typeof parsed === 'object' && parsed !== null ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * A JWT is classified by its own claims, which are not secret: the payload
 * is base64, not encrypted. The signature is never looked at or printed.
 */
function classifyJwt(token) {
  const [, payload] = token.split('.');
  const claims = payload === undefined ? null : base64UrlJson(payload);
  if (claims === null) return null; // Not a JWT after all: three dotted base64 runs.
  const role = typeof claims.role === 'string' ? claims.role : '';
  if (claims.iss === 'supabase-demo') {
    return { type: `jwt (Supabase local demo key, role ${role || 'none'})`, severity: 'public' };
  }
  if (role === 'anon') return { type: 'jwt (anon key)', severity: 'public' };
  if (role === 'service_role') return { type: 'jwt (service_role key)', severity: 'secret' };
  return { type: `jwt (role ${role || 'none'})`, severity: 'secret' };
}

/**
 * The detectors. Each regex is global; `classify` may return null to discard
 * a match that only looked like a secret, or override the type and severity.
 */
export const DETECTORS = [
  {
    type: 'jwt',
    severity: 'secret',
    regex: /eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
    classify: (match) => classifyJwt(match[0]),
  },
  {
    type: 'supabase secret key (sb_secret_)',
    severity: 'secret',
    regex: /sb_secret_[A-Za-z0-9_-]{16,}/g,
  },
  {
    type: 'supabase publishable key (sb_publishable_)',
    severity: 'public',
    regex: /sb_publishable_[A-Za-z0-9_-]{16,}/g,
  },
  { type: 'stripe live key', severity: 'secret', regex: /\b[rs]k_live_[A-Za-z0-9]{16,}/g },
  { type: 'stripe test key', severity: 'secret', regex: /\b[rs]k_test_[A-Za-z0-9]{16,}/g },
  { type: 'sk- API key', severity: 'secret', regex: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{32,}/g },
  {
    type: 'private key block',
    severity: 'secret',
    regex: /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/g,
  },
  { type: 'aws access key id', severity: 'secret', regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  {
    type: 'aws secret access key',
    severity: 'secret',
    regex: /aws_secret_access_key\s*[=:]\s*['"]?[A-Za-z0-9/+=]{40}/gi,
  },
  { type: 'github token', severity: 'secret', regex: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g },
  { type: 'slack token', severity: 'secret', regex: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { type: 'google api key', severity: 'secret', regex: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  {
    type: 'expo / eas token',
    severity: 'secret',
    regex:
      /\b(?:EXPO_TOKEN|EXPO_ACCESS_TOKEN|EXPO_PUSH_ACCESS_TOKEN|EAS_TOKEN)\s*[=:]\s*['"]?([A-Za-z0-9_-]{20,})/g,
  },
  {
    type: 'service_role key assigned a value',
    severity: 'secret',
    regex: /service_role(?:_key)?['"]?\s*[=:]\s*['"]?([A-Za-z0-9_.-]{24,})/gi,
    classify: (match) =>
      // A JWT on the same line is reported by the jwt detector, classified by
      // its own claims; this one is for a raw value.
      match[1]?.startsWith('eyJ') ? null : {},
  },
  {
    type: 'password in a connection url',
    severity: 'secret',
    regex: /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@'"`<>()]+:([^\s@/'"`<>()]+)@([^\s/'"`<>?#]+)/gi,
    classify: (match) =>
      isPlaceholderPassword(match[1] ?? '') || isReservedHost(match[2] ?? '') ? null : {},
  },
];

/**
 * Where a match is not what it looks like, because of the file it is in.
 *
 * Firebase's `google-services.json` carries an Android API key that is a
 * client identifier, not a credential: it ships inside every APK, EAS needs
 * the file in the repository to build (commit 4a49707), and Google's own
 * guidance is to restrict the key by package name and API rather than to hide
 * it. It is reported as public so it stays visible, with that caveat.
 */
const PATH_RULES = [
  {
    path: /(^|\/)(google-services\.json|GoogleService-Info\.plist)$/,
    type: 'google api key',
    override: {
      type: 'google api key (Firebase client config; public by design, restrict it in Google Cloud)',
      severity: 'public',
    },
  },
];

/**
 * Findings that were looked at and are not secrets, with the reason.
 *
 * Matched on the file and the type, never on the value, so an entry here
 * cannot excuse a different secret that later appears in the same file under
 * a different type. Listed, not silenced: the run prints each one.
 */
export const ALLOWED = [
  {
    path: 'tests/helpers/fake-gotrue.ts',
    type: 'service_role key assigned a value',
    reason:
      "FAKE_SERVICE_ROLE_KEY, a made-up value the fake Supabase Auth server accepts (agent B3's MFA work, 2026-09-27); it opens nothing real",
  },
  {
    path: 'tests/integration/observability.test.ts',
    type: 'service_role key assigned a value',
    reason:
      'a made-up value ("...should-never-appear") the redaction test sends so it can prove it never reaches a log',
  },
];

function applyPathRules(path, finding) {
  if (path === undefined) return finding;
  for (const rule of PATH_RULES) {
    if (rule.type === finding.type && rule.path.test(path)) return { ...finding, ...rule.override };
  }
  const allowed = ALLOWED.find((entry) => entry.path === path && entry.type === finding.type);
  return allowed === undefined
    ? finding
    : { ...finding, severity: 'allowed', reason: allowed.reason };
}

/**
 * Every finding on one line of text: `{ type, severity }`, never the value.
 * `path`, when given, lets the file's own rules reclassify a match.
 */
export function scanLine(line, path) {
  const findings = [];
  for (const detector of DETECTORS) {
    detector.regex.lastIndex = 0;
    for (const match of line.matchAll(detector.regex)) {
      const override = detector.classify ? detector.classify(match) : {};
      if (override === null) continue;
      findings.push(
        applyPathRules(path, {
          type: override.type ?? detector.type,
          severity: override.severity ?? detector.severity,
        }),
      );
    }
  }
  return findings;
}

/** Every finding in a text, with its 1-based line number. */
export function scanText(text, path) {
  const findings = [];
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    for (const finding of scanLine(lines[index], path)) {
      findings.push({ line: index + 1, ...finding });
    }
  }
  return findings;
}

/**
 * An environment file with values: `.env`, `.env.local`, `.env.production`,
 * `supabase/.env` — anything but a template.
 */
export function isEnvironmentFile(path) {
  const name = path.split('/').pop() ?? '';
  return (name === '.env' || name.startsWith('.env.')) && !name.endsWith('.example');
}

function git(args, cwd) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout;
}

const MAX_FILE_BYTES = 2 * 1024 * 1024;

/** Every tracked file, as it is in the working tree now. */
export function scanTrackedFiles(root = process.cwd()) {
  const findings = [];
  const files = git(['ls-files', '-z'], root)
    .split('\0')
    .filter((path) => path !== '');
  for (const path of files) {
    if (isEnvironmentFile(path)) {
      findings.push({ where: path, type: 'environment file tracked', severity: 'secret' });
    }
    let bytes;
    try {
      const full = join(root, path);
      if (statSync(full).size > MAX_FILE_BYTES) continue;
      bytes = readFileSync(full);
    } catch {
      continue; // Deleted in the working tree but still in the index.
    }
    // Binary files (images, fonts, the .docx) carry no text to match.
    if (bytes.subarray(0, 8000).includes(0)) continue;
    for (const { line, ...finding } of scanText(bytes.toString('utf8'), path)) {
      findings.push({ where: `${path}:${String(line)}`, ...finding });
    }
  }
  return { findings, files: files.length };
}

/** Every environment file any commit on any ref ever added. */
function environmentFilesInHistory(root) {
  const findings = [];
  const output = git(
    ['log', '--all', '--diff-filter=A', '--name-only', '--format=commit %H'],
    root,
  );
  let commit = '';
  for (const line of output.split('\n')) {
    if (line.startsWith('commit ')) commit = line.slice('commit '.length, 'commit '.length + 12);
    else if (line.trim() !== '' && isEnvironmentFile(line.trim())) {
      findings.push({
        where: `${commit} ${line.trim()}`,
        type: 'environment file committed',
        severity: 'secret',
      });
    }
  }
  return findings;
}

/**
 * Every added line of every commit on every ref, streamed: the history is
 * read once, a line at a time, so its size does not matter. Merge commits
 * show no diff of their own here (git's default); what they bring in arrives
 * through the commits on the merged branch, which `--all` walks too.
 */
export async function scanHistory(root = process.cwd()) {
  const findings = environmentFilesInHistory(root);
  const commits = Number(git(['rev-list', '--all', '--count'], root).trim());
  const shallow = git(['rev-parse', '--is-shallow-repository'], root).trim() === 'true';

  const child = spawn(
    'git',
    ['log', '-p', '--all', '--no-color', '--no-ext-diff', '--unified=0', '--format=commit %H'],
    { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] },
  );
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });

  let commit = '';
  let file = '';
  let lineNumber = 0;
  for await (const line of lines) {
    if (line.startsWith('commit ')) {
      commit = line.slice('commit '.length, 'commit '.length + 12);
      continue;
    }
    if (line.startsWith('+++ ')) {
      file = line.startsWith('+++ b/') ? line.slice('+++ b/'.length) : line.slice(4);
      continue;
    }
    if (line.startsWith('--- ') || line.startsWith('diff --git ')) continue;
    if (line.startsWith('@@')) {
      const hunk = /\+(\d+)/.exec(line);
      lineNumber = hunk ? Number(hunk[1]) : 0;
      continue;
    }
    if (line.startsWith('+')) {
      for (const finding of scanLine(line.slice(1), file)) {
        findings.push({ where: `${commit} ${file}:${String(lineNumber)}`, ...finding });
      }
      lineNumber += 1;
    }
  }

  const code = await new Promise((resolve) => child.on('close', resolve));
  if (code !== 0) throw new Error(`git log exited ${String(code)}`);
  return { findings, commits, shallow };
}

function print(line) {
  process.stdout.write(`${line}\n`);
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  const args = new Set(process.argv.slice(2));

  if (args.has('--stdin')) {
    const findings = scanText(await readStdin());
    for (const finding of findings) print(JSON.stringify(finding));
    process.exitCode = findings.some((finding) => finding.severity === 'secret') ? 1 : 0;
    return;
  }

  const tracked = !args.has('--history');
  const history = !args.has('--tracked');
  const all = [];

  if (tracked) {
    const result = scanTrackedFiles();
    print(`tracked files scanned: ${String(result.files)}`);
    all.push(...result.findings.map((finding) => ({ scope: 'tree', ...finding })));
  }
  if (history) {
    const result = await scanHistory();
    const note = result.shallow ? ' (shallow clone: history incomplete)' : '';
    print(`commits scanned: ${String(result.commits)}${note}`);
    all.push(...result.findings.map((finding) => ({ scope: 'history', ...finding })));
  }

  const bySeverity = (severity) => all.filter((finding) => finding.severity === severity);
  const secrets = bySeverity('secret');
  const publics = bySeverity('public');
  const allowed = bySeverity('allowed');

  for (const finding of publics) {
    print(`public   ${finding.scope}  ${finding.where}  ${finding.type}`);
  }
  for (const finding of allowed) {
    print(`allowed  ${finding.scope}  ${finding.where}  ${finding.type}: ${finding.reason}`);
  }
  for (const finding of secrets) {
    print(`SECRET   ${finding.scope}  ${finding.where}  ${finding.type}`);
  }
  print(
    `findings: ${String(secrets.length)} secret, ${String(publics.length)} public, ` +
      `${String(allowed.length)} allowed`,
  );

  process.exitCode = secrets.length > 0 ? 1 : 0;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(String(error));
    process.exitCode = 2;
  });
}
