import next from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

const config = [
  ...next,
  ...nextTs,
  {
    // The page takes types from the server's modules and nothing that runs: a value import would ship zod and the repositories to the browser.
    files: ['components/**', 'lib/store/**', 'lib/domain/**', 'lib/contract.ts'],
    rules: {
      '@typescript-eslint/no-restricted-imports': ['error', { patterns: [{ group: ['**/server/**'], allowTypeImports: true, message: 'Only `import type` may cross from the page into lib/server.' }] }],
    },
  },
  { ignores: ['.next/**', 'next-env.d.ts', 'playwright-report/**', 'test-results/**', 'tests/e2e/__baselines__/**'] },
];

export default config;
