const readonly = (values) => Object.fromEntries(values.map((name) => [name, 'readonly']));

const nodeGlobals = readonly([
  'process',
  'Buffer',
  'console',
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
  'setImmediate',
  'clearImmediate',
  'URL',
  'URLSearchParams',
  'fetch',
  'AbortController',
  'AbortSignal',
  'FormData',
  'Blob',
  'TextEncoder',
  'TextDecoder',
  'DOMException',
  'structuredClone',
  'crypto',
]);

const browserGlobals = readonly([
  'window',
  'document',
  'navigator',
  'sessionStorage',
  'localStorage',
  'Element',
  'Event',
  'console',
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
  'URL',
  'URLSearchParams',
  'fetch',
  'AbortController',
  'AbortSignal',
  'FormData',
  'Blob',
  'File',
  'XMLHttpRequest',
  'crypto',
  'DOMException',
  'alert',
  'confirm',
  'globalThis',
  'performance',
]);

export default [
  {
    files: ['backend/**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: nodeGlobals,
    },
    rules: {
      'no-undef': 'error',
      'no-unreachable': 'error',
      'no-constant-condition': ['warn', { checkLoops: false }],
      'no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  {
    files: ['frontend/src/**/*.{js,jsx}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: browserGlobals,
    },
    rules: {
      'no-undef': 'error',
      'no-unreachable': 'error',
      'no-constant-condition': ['warn', { checkLoops: false }],
      // The core rule cannot see identifiers referenced only from JSX nodes;
      // don't report React component imports as unused without a React plugin.
      'no-unused-vars': 'off',
    },
  },
];
