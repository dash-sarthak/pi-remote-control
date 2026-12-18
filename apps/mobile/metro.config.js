// Metro config for the app. Expo's defaults already handle the pnpm monorepo.
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

/**
 * The workspace packages (`@pirc/client`, `@pirc/protocol`) are TypeScript
 * that imports siblings as `./name.js`, the form Node and tsc require. Metro
 * does not map `.js` to `.ts`, so a relative `.js` import is tried as `.ts`
 * first and falls back to the name as written.
 */
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName.startsWith('.') && moduleName.endsWith('.js')) {
    try {
      return context.resolveRequest(context, `${moduleName.slice(0, -3)}.ts`, platform);
    } catch {
      // Not a TypeScript sibling: resolve the import as written.
    }
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
