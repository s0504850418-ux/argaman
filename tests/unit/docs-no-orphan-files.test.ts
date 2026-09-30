import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * How the three stray "(2)" files got read as current, at least once
 * (the owner: "זה כבר קרה לי עם §32").
 *
 * `docs/ERD (2).md`, `docs/STATE_MACHINES (2).md` and
 * `docs/PRE_IMPLEMENTATION_CHECKLIST (2).md` were pre-freeze snapshots,
 * years stale, sitting in the same folder as the documents they were a
 * duplicate of, under a name a human — or an agent reading the folder — can
 * open by mistake and treat as current. Nothing else was wrong with them:
 * they were well-formed markdown, in the right directory, tracked in git.
 * The only thing that marked them as not-current was that no live document
 * ever pointed at them — and that fact is exactly the kind of thing this
 * suite can check and a person skimming a file listing cannot.
 *
 * The rule: every `docs/*.md` file must be named, by its filename, from at
 * least one other tracked file (another doc, a decision, a test, code — any
 * of them counts). A frozen document is always cited from somewhere,
 * because the entire point of freezing it is that other documents and code
 * point back at it as the authority. A file nothing points at is not part
 * of that web — whatever it is, it is not one of the frozen documents this
 * repository actually runs on.
 *
 * This does not stop a new stray copy from being *added* — it stops it from
 * *staying*: the next `pnpm test` after it lands fails here, by name, before
 * it has had a chance to be opened by mistake.
 */

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));

function trackedFiles(): string[] {
  return execFileSync('git', ['ls-files'], { cwd: REPO_ROOT, encoding: 'utf8' })
    .split('\n')
    .filter((line) => line.length > 0);
}

const DOC_FILE = /^docs\/[^/]+\.md$/;
// What could plausibly cite a doc by filename. Deliberately excludes
// lockfiles, generated fixtures and anything outside these extensions —
// they would only add noise (or, for a multi-MB lockfile, real slowness)
// without ever legitimately being where a frozen doc gets cited from.
const CAN_REFERENCE = /\.(md|ts|tsx|sql)$/;

describe('docs/*.md has no file that nothing else points at', () => {
  const files = trackedFiles();
  const docFiles = files.filter((f) => DOC_FILE.test(f));
  const referencingCandidates = files.filter((f) => CAN_REFERENCE.test(f));

  it('found the frozen docs to check (guards this file against a path change)', () => {
    expect(docFiles.length).toBeGreaterThan(5);
  });

  /*
   * An IO-heavy scan — every referencing candidate is read once per doc,
   * ~20k reads — that takes 5-25 seconds on a loaded Windows machine, over
   * vitest's default 5s. The explicit timeout is about the scan's size, not
   * its correctness: the invariant it proves is unchanged.
   */
  it(
    'every docs/*.md file is named, by filename, from at least one other tracked file',
    { timeout: 60_000 },
    () => {
      const orphans: string[] = [];

      for (const doc of docFiles) {
        const basename = doc.slice('docs/'.length); // e.g. "ERD.md"
        const referencedFrom = referencingCandidates.filter((candidate) => {
          if (candidate === doc) return false; // a doc doesn't count as citing itself
          const contents = readFileSync(join(REPO_ROOT, candidate), 'utf8');
          return contents.includes(basename);
        });

        if (referencedFrom.length === 0) {
          orphans.push(doc);
        }
      }

      expect(
        orphans,
        'These docs/*.md files are named by NOTHING else in the repo — the exact shape of the ' +
          'three pre-freeze "(2)" files this test was written to catch. Either wire the file into ' +
          "a live document (so a reader can tell it's current) or delete it — do not leave it " +
          'sitting unreferenced in docs/.',
      ).toEqual([]);
    },
  );
});
