export function pickGreeting(pool: readonly string[] | undefined, random: () => number = Math.random): string {
  if (!pool || pool.length === 0) return ''
  const index = Math.floor(random() * pool.length)
  return pool[Math.min(index, pool.length - 1)] ?? pool[0]
}
