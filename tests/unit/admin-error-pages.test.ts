import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * QA low finding 9: the web application had no not-found or error page, so an
 * unknown address or an escaped render error showed Next's English defaults
 * in a left-to-right layout.
 *
 * Next requires its error boundaries to be client components, which is the
 * only reason `use client` now appears in this interface. These checks keep it
 * to exactly those two files and keep them from importing anything that could
 * carry a token or data to the browser.
 */

const APP = fileURLToPath(new URL('../../apps/admin-web/src', import.meta.url));

function files(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const full = path.join(directory, entry);
    return statSync(full).isDirectory() ? files(full) : /\.tsx?$/.test(entry) ? [full] : [];
  });
}

function read(relative: string): string {
  return readFileSync(path.join(APP, relative), 'utf8');
}

describe('the error pages', () => {
  it('exist, and speak Hebrew', () => {
    expect(read('app/not-found.tsx')).toContain('הדף לא נמצא');
    expect(read('app/error.tsx')).toContain('משהו השתבש בטעינת המסך');
    expect(read('app/global-error.tsx')).toContain('<html lang="he" dir="rtl">');
  });

  it('show the digest and never the error message or stack', () => {
    for (const file of ['app/error.tsx', 'app/global-error.tsx']) {
      const source = read(file);
      expect(source, file).toContain('error.digest');
      expect(source, file).not.toMatch(/error\.(message|stack)/);
    }
  });

  it('confine `use client` to the two boundaries Next requires, importing nothing of the app', () => {
    const clientFiles = files(APP)
      .filter((file) => /^\s*['"]use client['"]/m.test(readFileSync(file, 'utf8')))
      .map((file) => path.relative(APP, file).replaceAll('\\', '/'))
      .sort();
    expect(clientFiles).toEqual(['app/error.tsx', 'app/global-error.tsx']);

    for (const file of clientFiles) {
      const imports = [
        ...read(file).matchAll(/^import .*from ['"]([^'"]+)['"]|^import ['"]([^'"]+)['"]/gm),
      ].map((match) => match[1] ?? match[2]);
      expect(
        imports.filter((specifier) => specifier !== './globals.css'),
        file,
      ).toEqual([]);
    }
  });

  it('keeps not-found a server component', () => {
    expect(read('app/not-found.tsx')).not.toMatch(/use client/);
  });
});
