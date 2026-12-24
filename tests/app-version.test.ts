import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const source = (file: string) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')

const version = /^(\d+\.\d+)\.\d+/.exec(String(JSON.parse(source('package.json')).version))?.[1]

// The browser modules cannot be imported by node --test, so each text is read from source independent of line breaks.
const places: [string, string, RegExp][] = [
 ['page title', 'index.html', /<title>\s*Nexus\s+([^\s<]+)\s+•\s+Mission control\s*<\/title>/],
 ['heading line', 'src/app/client.tsx', /<span className="eyebrow">\s*\{b\.name\}\s*\/\s*Nexus\s+([^\s<]+)\s*<\/span>/],
 ['tutorial version label', 'src/features/settings/Tutorial.tsx', /<span className="guide-version">\s*([^\s<]+)\s*<\/span>/],
 ['tutorial welcome heading', 'src/features/settings/Tutorial.tsx', /<h3>\s*Explore Nexus\s+([^\s<]+)\s*<\/h3>/],
 ['README title', 'README.md', /^# Nexus\s+(\S+)\s+Professional Edition/]
]

for (const [name, file, pattern] of places)
 test(`the ${name} carries the major and minor version of package.json`, () => {
  assert.ok(version, 'package.json has a major, minor and patch version')
  assert.equal(pattern.exec(source(file))?.[1], version, `${file}: update the ${name}`)
 })
