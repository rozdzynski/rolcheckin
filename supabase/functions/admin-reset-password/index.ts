import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from "https://esm.sh/@supabase/supabase-js@2"

// RŌL Check-In: sign-in + admin-only account actions.
//   { action:'login', username, password }  -> sign in by username or email (any capitalization); returns a session for that person.
//        Admins without a real login yet are upgraded here: the server checks their current password
//        against the stored hash, then creates a real login with that same password.
//   { authId, newPassword }                  -> (admin) set someone's password
//   { action:'delete', authId }              -> (admin) delete a login
//   { action:'create', email, password }     -> (admin) create a login for a new instructor
// Admin actions need a signed-in admin's token (Authorization: Bearer ...).
// Step 2 (database lock-down) is on: the old shared secret is no longer accepted.
const ALLOW_LEGACY_SECRET = false

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-admin-secret',
}
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), {
  status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
})
const URL_ = Deno.env.get('SUPABASE_URL') ?? ''
const admin = createClient(URL_, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', { auth: { persistSession: false } })
const anon = () => createClient(URL_, Deno.env.get('SUPABASE_ANON_KEY') ?? '', { auth: { persistSession: false } })

async function sha256Hex(s: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('')
}
function sameText(a: string, b: string) {
  if (a.length !== b.length) return false
  let r = 0
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return r === 0
}
const DEFAULT_ADMIN_HASH = 'a8baf5643e6d0882ad62dd851b612a7867be867a02fe7cdd9f56e54828875505'
const sessionOut = (s: any) => ({ access_token: s.access_token, refresh_token: s.refresh_token, expires_at: s.expires_at, expires_in: s.expires_in })

async function findAuthUserIdByEmail(email: string) {
  for (let page = 1; page < 20; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 })
    if (error) throw error
    const u = data.users.find((x: any) => (x.email || '').toLowerCase() === email.toLowerCase())
    if (u) return u.id
    if (data.users.length < 200) return null
  }
  return null
}

async function callerIsAdmin(req: Request) {
  const auth = req.headers.get('authorization') || ''
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : ''
  if (token) {
    const { data, error } = await admin.auth.getUser(token)
    if (!error && data?.user) {
      const { data: rows } = await admin.from('ROLInstructors').select('id').eq('authId', data.user.id).eq('role', 'admin').eq('archived', false).limit(1)
      if (rows && rows.length) return true
    }
  }
  if (ALLOW_LEGACY_SECRET) {
    const provided = req.headers.get('x-admin-secret')
    const expected = Deno.env.get('ADMIN_FUNCTION_SECRET')
    if (expected && provided && sameText(provided, expected)) return true
  }
  return false
}

// Find the person who is signing in: exact username first, then username or email in any capitalization.
// Only a single, unarchived match counts, so a lookalike name can never pick the wrong person.
async function findPerson(input: string) {
  const sel = 'id,username,email,role,archived,authId,passwordHash'
  const exact = await admin.from('ROLInstructors').select(sel).eq('username', input).limit(2)
  if (exact.error) throw exact.error
  if (exact.data && exact.data.length === 1) return exact.data[0]
  const pattern = input.replace(/[\\%_]/g, (m) => '\\' + m)
  const col = input.includes('@') ? 'email' : 'username'
  const r = await admin.from('ROLInstructors').select(sel).ilike(col, pattern).limit(5)
  if (r.error) throw r.error
  const live = (r.data || []).filter((x: any) => !x.archived)
  return live.length === 1 ? live[0] : null
}

async function login(username: string, password: string) {
  const bad = reply(401, { error: 'Invalid username or password.' })
  if (!username || !password) return bad
  let row: any = null
  try { row = await findPerson(username) } catch (_) { return reply(500, { error: 'Sign-in is unavailable right now.' }) }
  if (!row || !row.email || row.archived) return bad
  let adminDefault = false
  if (row.role === 'admin' && !row.authId) {
    // First sign-in after the upgrade: check the old stored password, then create the real login
    // After the lock-down the old password check lives in a server-only table
    const { data: legacy } = await admin.from('ROLAdminLogin').select('passwordHash').eq('username', row.username).limit(1)
    const stored = (legacy && legacy[0] && legacy[0].passwordHash) || row.passwordHash
    const h = await sha256Hex(password)
    if (!stored || !sameText(h, stored)) return bad
    adminDefault = stored === DEFAULT_ADMIN_HASH
    // Someone may have registered this email themselves before the upgrade → remove that login (and its sessions)
    const existing = await findAuthUserIdByEmail(row.email)
    if (existing) {
      const { data: linked } = await admin.from('ROLInstructors').select('id').eq('authId', existing).limit(1)
      if (linked && linked.length) return reply(500, { error: 'This email already belongs to another person.' })
      const { error: de } = await admin.auth.admin.deleteUser(existing)
      if (de) return reply(500, { error: 'Could not upgrade the admin login: ' + de.message })
    }
    const { data: cu, error: e } = await admin.auth.admin.createUser({ email: row.email, password, email_confirm: true })
    if (e || !cu?.user) return reply(500, { error: 'Could not upgrade the admin login: ' + (e?.message || 'unknown') })
    const authId = cu.user.id
    await admin.from('ROLInstructors').update({ authId }).eq('id', row.id)
    await admin.from('ROLAdminLogin').delete().eq('username', row.username)
    row.authId = authId
  } else if (row.role === 'admin') {
    adminDefault = (await sha256Hex(password)) === DEFAULT_ADMIN_HASH
  }
  const { data: s, error: se } = await anon().auth.signInWithPassword({ email: row.email, password })
  if (se || !s?.session) return bad
  return reply(200, { session: sessionOut(s.session), id: row.id, username: row.username, role: row.role, adminDefault })
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  try {
    const body = await req.json().catch(() => ({}))
    const { action } = body
    if (action === 'login') return await login(String(body.username || '').trim(), String(body.password || ''))

    if (!(await callerIsAdmin(req))) return reply(401, { error: 'Unauthorized' })

    if (action === 'create') {
      const { email, password } = body
      if (!email || !password || String(password).length < 6) return reply(400, { error: 'Email and a password of at least 6 characters are required' })
      const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true })
      if (error) return reply(400, { error: error.message })
      return reply(200, { success: true, authId: data.user?.id })
    }
    const { authId, newPassword } = body
    if (!authId) return reply(400, { error: 'Missing authId' })
    if (action === 'delete') {
      const { error } = await admin.auth.admin.deleteUser(authId)
      if (error && !/not.?found/i.test(error.message)) return reply(400, { error: error.message })
      return reply(200, { success: true })
    }
    if (!newPassword) return reply(400, { error: 'Missing newPassword' })
    if (String(newPassword).length < 6) return reply(400, { error: 'Password must be at least 6 characters' })
    const { error } = await admin.auth.admin.updateUserById(authId, { password: newPassword })
    if (error) return reply(400, { error: error.message })
    return reply(200, { success: true })
  } catch (e) {
    return reply(500, { error: (e as Error).message })
  }
})

