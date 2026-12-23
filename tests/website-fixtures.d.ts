// The two liquidbrain-start website modules that desktop-smoke.mjs loads at run time from the checkout beside
// AgentDashboard. The smoke imports them by file URL and checks their exports, so Nexus never compiles that
// checkout and a fresh clone without it still typechecks. Only the exports the smoke uses are declared.
// desktop-smoke.mjs names the modules liquidbrain-start/report.js and liquidbrain-start/orbit-view.js in JSDoc,
// where a star followed by a slash would end the comment. The patterns also match the ../liquidbrain-start paths.
declare module '*liquidbrain-start/report.js' {
 /** Wraps a rendered page body in the website's HTML document. */
 export function layout(body: string): string
}

declare module '*liquidbrain-start/orbit-view.js' {
 /** The signed-in member a Studio page renders for. */
 export interface OrbitViewer {
  role: string
  email: string
  /** Whether the member may use a feature. The smoke grants every permission. */
  can(permission: string): boolean
 }
 /** Renders the Studio page body that embeds the This PC frame. The smoke always passes null as the state. */
 export function orbitView(viewer: OrbitViewer, state: null): string
 /** The Studio client script served at /orbit/live.js. It targets the local engine at 127.0.0.1:4782. */
 export const orbitScript: string
}
