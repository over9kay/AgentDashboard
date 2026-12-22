// Keep a role's colour stable across the map, including during independent review.
const inks = new Map<string, string>([
 ['Developer', '#62ebcb'],
 ['Frontend', '#75b7ff'],
 ['Integrator', '#ffc176'],
 ['Architect', '#ba9bff'],
 ['Reviewer', '#c0a3ff'],
 ['QA Engineer', '#ffd084'],
 ['Performance Engineer', '#ff99be'],
 ['Researcher', '#84bfff'],
 ['Verification', '#ffc176']
])
const fallback: readonly string[] = ['#87d2f3', '#b7d883', '#98a9ff', '#eb9dca']
export function taskInk(profile: string): string {
 const name = profile || 'Developer'
 return inks.get(name) || fallback[Array.from(name).reduce((n, c) => n + c.charCodeAt(0), 0) % fallback.length]
}
