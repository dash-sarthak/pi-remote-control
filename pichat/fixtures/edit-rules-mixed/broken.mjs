// A rule module that fails on import: the loader must skip it, not brick sessions.
throw new Error('broken rule on purpose')
