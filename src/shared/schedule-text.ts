// When a scheduled job runs, and how Nexus says it. Pure, so the engine and the dashboard share it.

export type Schedule =
 | {kind: 'hourly'; minute: number} // 0..59
 | {kind: 'daily' | 'weekdays'; time: string} // 'HH:MM', local time of the PC
 | {kind: 'weekly'; day: number; time: string} // 0 = Sunday
 | {kind: 'once'; at: number} // epoch milliseconds
 | {kind: 'manual'}

// How many jobs one project can hold.
export const MAX_JOBS = 20
export const WEEK_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const two = (value: number) => String(value).padStart(2, '0')

/** Who a chat message is from. A job's message is sent in the owner's name, so it says which job it was. */
export const sender = (message: {who: string; job?: string}) => (message.job ? 'Scheduled: ' + message.job : message.who)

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
