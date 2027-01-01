// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

module.exports = defineConfig([
  expoConfig,
  {
    // What `lakonc` writes is checked by its own tests, under strict `tsc`.
    ignores: ['dist/*', 'src/lakon/generated/*', 'src/lakon/_*/*'],
  },
]);
