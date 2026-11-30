import js from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  { ignores: ['node_modules/', 'build/', 'tools/', 'java/'] },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    files: ['public/**/*'],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ['*.cjs'],
    languageOptions: { globals: { ...globals.node, ...globals.commonjs } },
  },
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
)
