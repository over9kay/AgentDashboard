// Shared by the PC and the Studio Worker. These actions have no shell, host
// path, arbitrary settings or merge-policy fields.
/** @typedef {{source: string, target: string, relation: 'depends' | 'parent'}} GraphLink */

/** @param {unknown} s */
const token = s => typeof s === 'string' && /^[a-z0-9][\w.-]{0,87}$/i.test(s) && !['constructor', 'prototype'].includes(s)
/**
 * @param {unknown} v
 * @param {number} max
 * @returns {v is string}
 */
const text = (v, max) => typeof v === 'string' && v.length <= max
/**
 * Backslash, colon or a C0 control character (U+0000 to U+001F).
 * @param {string} v
 */
const reserved = v => [...v].some(c => c === '\\' || c === ':' || c.charCodeAt(0) < 0x20)
/** @param {unknown} v */
const relative = v => text(v, 512) && !reserved(v) && !v.startsWith('/') && !v.split('/').some(s => s === '.' || s === '..')
/**
 * @param {unknown} v
 * @returns {v is Record<string, unknown>}
 */
const object = v => !!v && typeof v === 'object' && !Array.isArray(v)
/**
 * @param {object} d
 * @param {...string} valid
 */
const keys = (d, ...valid) => Object.keys(d).every(k => valid.includes(k))
/** @param {unknown} v */
const point = v => object(v) && keys(v, 'x', 'y') && [v.x, v.y].every(n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) < 1e7)
/** @param {unknown} v */
const positions = v => object(v) && Object.entries(v).length <= 1000 && Object.entries(v).every(([k, p]) => token(k) && point(p))
/**
 * @param {unknown} v
 * @returns {v is GraphLink}
 */
const link = v => object(v) && token(v.source) && token(v.target) && v.source !== v.target && (v.relation === 'depends' || v.relation === 'parent')
/**
 * @param {unknown} v
 * @returns {v is string[]}
 */
const ids = v => Array.isArray(v) && v.length <= 250 && v.every(token) && v.length === new Set(v).size
export const kinds = ['task', 'group', 'note', 'decision', 'verification', 'milestone']
/** @param {unknown} d */
export function validWorkspaceAction(d) {
 if (!object(d) || !text(d.board, 96) || !d.board.trim()) return false
 /** @param {...string} rest */
 const fields = (...rest) => keys(d, 'op', 'board', 'action', ...rest)
 /**
  * @param {string} key
  * @param {(value: unknown) => boolean} f
  */
 const optional = (key, f) => d[key] === undefined || f(d[key])
 const offset = optional('offset', n => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= 1e7)
 const {op, action: a, id} = d
 // Every accepted action is a string, so other values could never match below.
 if (typeof a !== 'string') return false
 if (op === 'cloud') {
  /** @param {unknown} v */
  const template = v => typeof v === 'string' && ['auto', 'website', 'game', 'api', 'private'].includes(v)
  if (a === 'detect') return fields('template') && optional('template', template)
  if (['inspect', 'setup'].includes(a))
   return (
    fields('worker', 'domain', 'private', 'existing', 'preview', 'template', 'autoRollback') &&
    text(d.worker, 63) &&
    /^[a-z0-9][a-z0-9-]*$/.test(d.worker) &&
    text(d.domain, 253) &&
    (!d.domain || /^(?:[a-z0-9][a-z0-9-]{0,62}\.)+[a-z]{2,63}$/.test(d.domain)) &&
    template(d.template) &&
    ['private', 'existing', 'preview', 'autoRollback'].every(k => typeof d[k] === 'boolean') &&
    !(d.private && (d.preview || d.domain || d.autoRollback))
   )
  if (a === 'logs') return fields('id') && token(id)
  if (a === 'secret')
   return fields('name', 'value') && text(d.name, 128) && /^[A-Za-z_][A-Za-z_0-9]*$/.test(d.name) && text(d.value, 5000) && !!d.value && !d.value.includes('\0')
  return ['history', 'advice', 'preview', 'release', 'redeploy', 'rollback', 'health'].includes(a) && fields()
 }
 if (op === 'archive') {
  const tab = typeof d.tab === 'string' && ['tasks', 'runs', 'conversations', 'changes'].includes(d.tab)
  if (a === 'list') return tab && fields('tab', 'offset', 'q') && offset && optional('q', s => text(s, 200))
  if (a === 'detail') return tab && fields('tab', 'id', 'offset') && offset && token(id)
  if (['fresh', 'completed'].includes(a)) return fields()
  if (a === 'auto') return fields('days') && typeof d.days === 'number' && [0, 1, 7, 30].includes(d.days)
  return ['continue', 'archiveTask', 'restoreTask', 'duplicateTask'].includes(a) && fields('id') && token(id)
 }
 if (op === 'roadmap') {
  if (a === 'commit') return fields('id', 'offset') && offset && typeof id === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(id)
  return ['page', 'tasks'].includes(a) && fields('offset') && offset
 }
 if (op === 'files')
  return (
   ['view', 'search'].includes(a) &&
   fields('query', 'path', 'focus', 'type', 'dependencies', 'build', 'git', 'refresh', 'offset') &&
   offset &&
   optional('query', s => text(s, 160)) &&
   optional('path', relative) &&
   optional('focus', relative) &&
   optional('type', s => text(s, 32)) &&
   ['dependencies', 'build', 'git', 'refresh'].every(k => optional(k, v => typeof v === 'boolean'))
  )
 if (op !== 'graph') return false
 switch (a) {
  case 'connect':
  case 'disconnect':
   return fields('source', 'target', 'relation') && link(d)
  case 'layout':
   return fields('layout') && positions(d.layout)
  case 'group':
   return fields('ids', 'position') && ids(d.ids) && d.ids.length > 0 && optional('position', point)
  case 'duplicate':
   return fields('ids', 'positions') && ids(d.ids) && d.ids.length > 0 && optional('positions', positions)
  case 'pin':
   return fields('kind', 'id') && (d.kind === 'file' ? relative(id) && !!id : d.kind === 'task' && token(id))
  case 'templates':
   return fields()
  case 'saveTemplate':
   return fields('name', 'ids') && ids(d.ids) && d.ids.length > 0 && text(d.name, 80) && !!d.name.trim()
  case 'applyTemplate':
  case 'removeTemplate':
  case 'complete':
  case 'reopen':
  case 'verify':
   return fields('id') && token(id)
  case 'save':
   return (
    fields('id', 'kind', 'title', 'detail', 'priority', 'scope', 'profile', 'criteria', 'parent', 'depends', 'due', 'position', 'before', 'insert') &&
    optional('id', token) &&
    typeof d.kind === 'string' &&
    kinds.includes(d.kind) &&
    text(d.title, 240) &&
    !!d.title.trim() &&
    ['detail', 'scope', 'criteria'].every(k => optional(k, v => text(v, 12000))) &&
    optional('profile', v => text(v, 60)) &&
    optional('priority', n => typeof n === 'number' && Number.isInteger(n) && n >= -10 && n <= 100) &&
    optional('parent', v => v === '' || token(v)) &&
    optional('depends', ids) &&
    optional('position', point) &&
    optional('before', token) &&
    optional('insert', v => link(v) && keys(v, 'source', 'target', 'relation')) &&
    optional(
     'due',
     v => v === '' || (text(v, 10) && /^\d{4}-\d\d-\d\d$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v)
    )
   )
 }
 return false
}
