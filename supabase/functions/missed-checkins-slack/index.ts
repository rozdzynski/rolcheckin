import { createClient } from "https://esm.sh/@supabase/supabase-js@2"
import { missedFor, isClosedDay, slackText, chicagoParts, addDays } from "./missed.js"

// RŌL Check-In · daily Slack note of yesterday's classes with no check-in.
// Called by the database scheduler at 13:00 and 14:00 UTC; only acts at 8–9am Chicago time,
// at most once per day, and posts only when something was missed. Nothing is posted for a day the
// academy was closed (any studio closure or holiday on the calendar for that day).
// { test: true } posts a test message (up to 5 per day) to confirm Slack is connected.
const db = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', { auth: { persistSession: false } })
const APP_URL = 'https://rolcheckin.netlify.app'
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

Deno.serve(async (req) => {
  try {
    const body = await req.json().catch(() => ({}))
    const test = body && body.test === true
    const hook = Deno.env.get('SLACK_MISSED_WEBHOOK')
    if (!hook) return json(500, { error: 'Slack webhook is not set up yet' })
    const now = chicagoParts()
    if (!test && now.hour !== 8 && now.hour !== 9) return json(200, { skipped: 'outside 8–9am Chicago', hour: now.hour })
    const day = addDays(now.date, -1)
    // Real run: once a day. Test: up to 5 a day (so the channel can't be flooded).
    let job = ''
    for (const j of test ? ['missed-slack-test', 'missed-slack-test-2', 'missed-slack-test-3', 'missed-slack-test-4', 'missed-slack-test-5'] : ['missed-slack']) {
      const { error } = await db.from('ROLJobLog').insert({ job: j, day })
      if (!error) { job = j; break }
    }
    if (!job) return json(200, { skipped: 'already done today', day })

    const [c, i, k, t] = await Promise.all([
      db.from('ROLClasses').select('id,name,schedule,team,archived,instructors'),
      db.from('ROLInstructors').select('id,name,archived,slackExclude'),
      db.from('ROLCheckins').select('classId,date,archived').eq('date', day),
      db.from('ROLTimeOff').select('instructorId,startDate,endDate,reason').lte('startDate', day).gte('endDate', day),
    ])
    const err = c.error || i.error || k.error || t.error
    if (err) { await db.from('ROLJobLog').delete().eq('job', job).eq('day', day); return json(500, { error: err.message }) }
    const closed = isClosedDay(day, t.data ?? [])
    if (closed && !test) { await db.from('ROLJobLog').update({ detail: 'closed' }).eq('job', job).eq('day', day); return json(200, { sent: false, day, closed: true }) }
    const list = missedFor(day, { classes: c.data ?? [], instructors: i.data ?? [], checkins: k.data ?? [], timeOff: t.data ?? [] })
    if (!list.length && !test) return json(200, { sent: false, day, missed: 0 })

    const text = test
      ? (list.length
        ? '🧪 Test · this is what the 8am message would look like today:\n\n' + slackText(day, list, APP_URL)
        : closed ? '🧪 Test · the academy was closed yesterday (holiday or closure), so there would be no message today.'
        : '🧪 Test · nothing was missed yesterday, so there would be no message today.')
      : slackText(day, list, APP_URL)
    const res = await fetch(hook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) })
    if (!res.ok) {
      await db.from('ROLJobLog').delete().eq('job', job).eq('day', day)
      return json(502, { error: 'Slack said ' + res.status + ': ' + (await res.text()).slice(0, 200) })
    }
    await db.from('ROLJobLog').update({ detail: list.length + ' missed' }).eq('job', job).eq('day', day)
    return json(200, { sent: true, day, missed: list.length })
  } catch (e) {
    return json(500, { error: (e as Error).message })
  }
})

