export const sections = [
 {
  key: 'mission',
  label: 'Mission Control',
  tabs: [
   {view: 'map', label: 'Map'},
   {view: 'tasks', label: 'Task Board'},
   {view: 'chat', label: 'Chat'}
  ]
 },
 // Decisions, changes and the project's own files, use and notes live together, so what waits for the
 // owner is always behind the same icon.
 {
  key: 'project',
  label: 'Project',
  tabs: [
   {view: 'attention', label: 'Attention'},
   {view: 'review', label: 'Changes'},
   {view: 'merged', label: 'Merged'},
   {view: 'files', label: 'Files'},
   {view: 'resources', label: 'Resources'},
   {view: 'memory', label: 'Memory'}
  ]
 },
 {
  key: 'agents',
  label: 'Agents',
  tabs: [
   {view: 'agents', label: 'Profiles'},
   {view: 'active', label: 'Active Runs'}
  ]
 },
 {
  key: 'timeline',
  label: 'Timeline',
  tabs: [
   {view: 'timeline', label: 'Roadmap'},
   {view: 'scheduled', label: 'Scheduled'},
   {view: 'execution', label: 'Execution'},
   {view: 'history', label: 'History'}
  ]
 },
 {
  key: 'settings',
  label: 'Settings',
  tabs: [
   {view: 'settings', label: 'General'},
   {view: 'deployments', label: 'Deployments'},
   {view: 'backups', label: 'Backups'},
   {view: 'connections', label: 'Connections'},
   {view: 'appearance', label: 'Appearance'},
   {view: 'help', label: 'Help & Tutorial'}
  ]
 }
] as const

export type Section = (typeof sections)[number]
export type View = Section['tabs'][number]['view']

export function sectionFor(view: string) {
 return sections.find(section => section.tabs.some(tab => tab.view === view)) ?? sections[0]
}

export function tabStorageKey(board: string, section: Section) {
 return 'orbit.tab.' + section.key + '.' + board
}

// Mission Control has no separate tab row. Map, Task Board and Chat each show a
// compact switcher in their own page header instead.
export function headerSwitcher(section: Section) {
 return section.key === 'mission'
}

// Roving tabindex for every tab list: Left/Right wrap, Home/End jump. Other keys return null.
export function rovingIndex(key: string, index: number, count: number): number | null {
 if (count < 1) return null
 switch (key) {
  case 'ArrowLeft':
   return (index + count - 1) % count
  case 'ArrowRight':
   return (index + 1) % count
  case 'Home':
   return 0
  case 'End':
   return count - 1
  default:
   return null
 }
}

// Attention opens by itself while something waits and is empty afterwards, so a visit there keeps the tab to go back to.
export function remembersTab(view: string) {
 return view !== 'attention'
}

// Only the rail restores a previous tab. Direct links and tab clicks always open their exact target.
export function railTarget(section: Section, remembered: string | null, pending: number): View {
 if (section.key === 'project' && pending > 0) return 'attention'
 const tab = section.tabs.find(tab => tab.view === remembered)
 return tab?.view ?? (section.key === 'project' ? 'files' : section.tabs[0].view)
}
