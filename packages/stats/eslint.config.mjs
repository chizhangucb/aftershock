import tseslint from '@typescript-eslint/eslint-plugin';

const config = [
  ...tseslint.configs['flat/recommended'],
  {
    // The library runs in the browser, on the server and in the report export, so it may use the language and nothing else.
    files: ['src/**/*.ts'],
    rules: {
      'no-restricted-globals': ['error', 'window', 'document', 'process', 'Buffer', 'require', 'navigator', 'crypto', 'fetch'],
      'no-restricted-imports': ['error', { patterns: [{ regex: '^[^.]', message: 'packages/stats has no runtime dependencies: import only its own files.' }] }],
      'no-restricted-properties': ['error', { object: 'Math', property: 'random', message: 'Results must be reproducible. Use seededRandom in ab.ts.' }],
    },
  },
  { ignores: ['reference/**'] },
];

export default config;
