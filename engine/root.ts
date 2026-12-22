import {dirname} from 'node:path'

// The runtime entry points, dependency tree and local state stay at the installation root.
export const installRoot = dirname(import.meta.dirname)
