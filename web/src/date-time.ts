// Use the offset at the event, including daylight saving, with a 00–23 hour cycle.
export function localDate(ms: number) {
  return new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 19)
}
export const localTimestamp = (ms: number) => localDate(ms).replace('T', ' ')
export const localTime = (ms: number) => localDate(ms).slice(11)
