/**
 * Types for the matchers `expo-router/testing-library` adds to `expect` at
 * runtime; the package ships no declarations for them.
 */
declare global {
  namespace jest {
    interface Matchers<R> {
      /** The router's current pathname equals `pathname`. */
      toHavePathname(pathname: string): R;
      /** The router's current pathname, with its query, equals `pathname`. */
      toHavePathnameWithParams(pathname: string): R;
    }
  }
}

export {};
