// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';
import prettier from 'eslint-config-prettier';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/.next/**',
      '**/.expo/**',
      '**/coverage/**',
      'docs/**',
      'supabase/.temp/**',
      // Local agent/editor session state, including git worktrees an assistant
      // may open under it. Git-ignored already; never part of the codebase.
      '.claude/**',
      // Root-level git worktrees (git worktree add ../.worktrees/<name> or
      // similar) — the same local, git-ignored, not-part-of-the-codebase case
      // as .claude/** above, just at the repo root instead of under .claude.
      // Each worktree's own checkout lints itself when verify runs there.
      '.worktrees/**',
      // Deno-runtime entrypoints: linted by `deno lint`, not by the Node ESLint
      // toolchain, since they use Deno globals and URL/npm: import specifiers.
      'supabase/functions/**',
      // End-to-end suites: written against Playwright and Maestro, which are
      // installed on the machine that runs them rather than depended on here.
      // See tests/e2e/README.md.
      'tests/e2e/**',
    ],
  },

  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,

  {
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.node, ...globals.es2022 },
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    linterOptions: {
      reportUnusedDisableDirectives: 'error',
    },
    rules: {
      /* Correctness over convenience — see Doc 2 §0. */
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/await-thenable': 'error',
      '@typescript-eslint/require-await': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      '@typescript-eslint/no-unnecessary-condition': 'off',
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-console': ['error', { allow: ['warn', 'error'] }],
      'no-restricted-syntax': [
        'error',
        {
          // Money is NUMERIC end to end (Doc 2 §6 / ERD §13). parseFloat on a
          // money string silently reintroduces binary floating point.
          selector: "CallExpression[callee.name='parseFloat']",
          message:
            'parseFloat is banned. Money must never round-trip through a float — use the Money helpers in @argaman/business-rules.',
        },
      ],
    },
  },

  {
    files: ['**/*.js', '**/*.cjs', '**/*.mjs'],
    ...tseslint.configs.disableTypeChecked,
  },

  {
    // Metro and Babel load their configuration through CommonJS require; these
    // two files cannot be ES modules.
    files: ['**/metro.config.js', '**/babel.config.js'],
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
    },
  },

  {
    files: ['**/*.test.ts', '**/*.spec.ts', 'tests/**/*.ts'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
      'no-console': 'off',
    },
  },

  prettier,
);
