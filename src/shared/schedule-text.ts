// When a scheduled job runs, and how Nexus says it. Pure, so the engine and the dashboard share it.

export type Schedule =
 | {kind: 'hourly'; minute: number} // 0..59
 | {kind: 'daily' | 'weekdays'; time: string} // 'HH:MM', local time of the PC
 | {kind: 'weekly'; day: number; time: string} // 0 = Sunday
 | {kind: 'once'; at: number} // epoch milliseconds
 | {kind: 'manual'}

export const WEEK_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const two = (value: number) => String(value).padStart(2, '0')

export function describe(s: Schedule): string {
 switch (s.kind) {
  case 'hourly':
   return 'Every hour at :' + two(s.minute)
  case 'daily':
   return 'Every day at ' + s.time
  case 'weekdays':
   return 'Every weekday at ' + s.time
  case 'weekly':
   return 'Every ' + WEEK_DAYS[s.day] + ' at ' + s.time
  case 'once': {
   const at = new Date(s.at)
   return `Once on ${at.getDate()} ${months[at.getMonth()]} ${at.getFullYear()}, ${two(at.getHours())}:${two(at.getMinutes())}`
  }
  case 'manual':
   return 'Only when you press Run now'
 }
}
