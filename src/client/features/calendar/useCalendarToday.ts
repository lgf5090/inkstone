import { useEffect, useState } from 'react'
import { Temporal } from 'temporal-polyfill'

export function todayInZone(timeZone: string): Temporal.PlainDate {
  return Temporal.Instant.fromEpochMilliseconds(Date.now()).toZonedDateTimeISO(timeZone).toPlainDate()
}

function nextMidnightMs(timeZone: string, nowMs: number): number {
  const today = Temporal.Instant.fromEpochMilliseconds(nowMs).toZonedDateTimeISO(timeZone).toPlainDate()
  const tomorrow = today.add({ days: 1 })
  const start = tomorrow.toZonedDateTime({ timeZone, plainTime: Temporal.PlainTime.from('00:00') })
  return Number(start.epochMilliseconds)
}

export function useCalendarToday(timeZone: string): Temporal.PlainDate {
  const [today, setToday] = useState(() => todayInZone(timeZone))
  useEffect(() => {
    const refresh = (): void => {
      const next = todayInZone(timeZone)
      setToday(current => next.toString() === current.toString() ? current : next)
    }
    refresh()
    let timer: number | undefined
    const schedule = (): void => {
      const nowMs = Date.now()
      const wait = Math.max(1000, nextMidnightMs(timeZone, nowMs) - nowMs + 50)
      timer = window.setTimeout(() => {
        refresh()
        schedule()
      }, wait)
    }
    schedule()
    const onVisibility = (): void => {
      if (document.visibilityState === 'visible') refresh()
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('focus', refresh)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('focus', refresh)
    }
  }, [timeZone])
  return today
}