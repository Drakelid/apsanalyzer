import reactHooks from 'eslint-plugin-react-hooks'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  { ignores: ['dist', 'dist-pregnancy', 'coverage', 'node_modules', 'playwright-report', 'test-results'] },
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
      'no-console': 'error',
      'no-eval': 'error',
      'no-restricted-syntax': [
        'error',
        {
          selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
          message: 'Text from connected sources is untrusted. Never insert it as HTML.',
        },
      ],
    },
  },
  {
    // The analysis must stay free of storage, network and screen code.
    files: ['src/analysis/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: ['**/data/**', '**/app/**', 'react', 'react-dom', 'dexie', 'zod'] },
      ],
      'no-restricted-globals': ['error', 'fetch', 'window', 'document', 'indexedDB', 'localStorage'],
      'no-restricted-properties': [
        'error',
        { object: 'Date', property: 'now', message: 'Use input.asOf.' },
        { object: 'Math', property: 'random', message: 'Use seededRandom.' },
      ],
    },
  },
  {
    files: ['src/data/**/*.ts'],
    rules: { 'no-restricted-imports': ['error', { patterns: ['**/app/**', 'react', 'react-dom'] }] },
  },
)
