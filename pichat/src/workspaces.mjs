import { readFileSync, writeFileSync } from 'node:fs'

/**
 * The workspace list, always starting with the default scratch workspace.
 *
 * @param {string} file JSON storage path
 * @param {string} defaultPath absolute path of the scratch workspace
 * @returns {string[]} workspace paths, default first
 */
export const loadWorkspaces = (file, defaultPath) => [
  defaultPath,
  ...readWorkspacesFile(file).filter((path) => path !== defaultPath),
]

/**
 * Append a path once.
 *
 * @param {string[]} list
 * @param {string} path
 * @returns {string[]}
 */
export const addWorkspacePath = (list, path) => (list.includes(path) ? list : [...list, path])

/**
 * @param {string} file
 * @returns {string[]} the stored list, or an empty list when the file is
 *   missing or not valid JSON.
 */
export const readWorkspacesFile = (file) => {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return Array.isArray(parsed) ? parsed.filter((p) => typeof p === 'string') : []
  } catch {
    return []
  }
}

/**
 * @param {string} file
 * @param {string[]} list
 * @returns {void}
 */
export const writeWorkspacesFile = (file, list) => {
  writeFileSync(file, JSON.stringify(list, null, 2))
}
