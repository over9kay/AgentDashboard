import {copyFileSync, mkdirSync, readdirSync} from 'node:fs'
import {dirname, join} from 'node:path'

// Fixtures get the same engine modules as server.mjs. Never copy installation data or credentials.
/** @param {string} destination */
export function copyEngine(destination) {
 const root = dirname(import.meta.dirname)
 for (const name of ['server.mjs', 'sync.ts', 'nexus-stdio.mjs']) {
  copyFileSync(join(root, name), join(destination, name))
 }
 /** @param {string} dir */
 function visit(dir) {
  mkdirSync(join(destination, dir), {recursive: true})
  for (const entry of readdirSync(join(root, dir), {withFileTypes: true})) {
   const name = entry.name
   if (name.startsWith('.') || name === 'node_modules' || entry.isSymbolicLink()) continue
   const target = join(dir, name)
   if (entry.isDirectory()) visit(target)
   else if (entry.isFile() && ['.ts', '.mjs', '.js'].some(ext => name.endsWith(ext)) && !name.includes('.test.')) {
    copyFileSync(join(root, target), join(destination, target))
   }
  }
 }
 for (const name of ['engine', 'integrations', 'src/shared']) visit(name)
}
