module.exports = {
  extends: ['html-validate:recommended'],
  rules: {
    // prettier owns the surface form: lowercase doctype, self-closed voids.
    'doctype-style': 'off',
    'void-style': ['error', { style: 'selfclose' }],
  },
}
