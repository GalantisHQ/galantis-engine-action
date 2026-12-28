/* Sends one email with Galantis Engine from a step of a workflow. Plain JavaScript, and nothing to install. */
import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, globSync, readFileSync, statSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'

const API = 'https://api.engine.galantis.com/api/v1/messages'
const CLIENT = 'github-action/1.0.0'
const TIMEOUT = 30_000
const ATTEMPTS = 3
/** The most seconds a step waits because the API asks it to. */
const LONGEST_ASKED = 30

/** Why the email did not go: a word to look up, and what to do. */
class NotSent extends Error {
  constructor(reason, fix, { docs, id, again = false, after } = {}) {
    super([`${reason}: ${fix}`, docs].filter(Boolean).join(' '))
    Object.assign(this, { id, again, after })
  }
}

/** Runs the step with the environment that GitHub gives it, and returns its exit code. */
export async function run(env, call = fetch) {
  try {
    const key = keyOf(env)
    const email = emailOf(env)
    const sent = await send(email, key, onceFor(env, email), call)
    output(env, sent)
    console.log(`The email is ${sent.status.replaceAll('_', ' ')}. Its id is ${sent.id}.`)
    return 0
  } catch (error) {
    if (!(error instanceof NotSent)) throw error
    if (error.id) output(env, { id: error.id, status: 'refused' })
    // A command of GitHub: the line stands in red on the page of the run.
    console.log(`::error title=Email not sent::${escaped(error.message)}`)
    return 1
  }
}

/** An input as GitHub hands it over: in capitals, and empty when nobody gave it. */
const input = (env, name) => env[`INPUT_${name.toUpperCase()}`] ?? ''

function keyOf(env) {
  const key = input(env, 'key').trim()
  if (key === '')
    throw new NotSent(
      'key_missing',
      'Give `key` from a secret: `key: ${{ secrets.GALANTIS_API_KEY }}`. A run for a pull request from a fork gets no secrets.',
    )
  if (!/^gk_\S+$/.test(key)) throw new NotSent('key_invalid', 'A key starts with gk_. Copy it again from your console, whole.')
  return key
}

function emailOf(env) {
  const [to, from, subject, category] = ['to', 'from', 'subject', 'category'].map((name) => input(env, name).trim())
  const [text, html] = [input(env, 'text'), input(env, 'html')]
  if (to === '') throw new NotSent('to_missing', 'Give one address in `to`.')
  const addresses = to.match(/[^\s<>,;"]+@[^\s<>,;"]+/g) ?? []
  if (addresses.length > 1)
    throw new NotSent('to_single', 'The API takes one address in `to`. Give the address of a group, or a step for each person.')
  if (subject === '') throw new NotSent('subject_missing', 'Give a `subject`.')
  if (text.trim() === '' && html.trim() === '') throw new NotSent('content_missing', 'Give a `text` or an `html`.')
  const attachments = filesOf(env)
  return {
    channel: 'email',
    to: addresses[0] ?? to,
    ...(from && { from }),
    subject,
    ...(text.trim() && { text }),
    ...(html.trim() && { html }),
    category: category || 'transactional',
    ...(attachments.length > 0 && { attachments }),
  }
}

/** The files behind each line of `files`. A line that finds nothing is an error, and not an email without its report. */
function filesOf(env) {
  const folder = env.GITHUB_WORKSPACE ?? process.cwd()
  const lines = input(env, 'files').split('\n').map((line) => line.trim())
  const paths = lines.filter(Boolean).flatMap((line) => {
    const found = existsSync(resolve(folder, line)) ? [line] : globSync(line, { cwd: folder }).sort()
    const files = found.map((path) => resolve(folder, path)).filter((path) => statSync(path).isFile())
    if (files.length === 0) throw new NotSent('file_missing', `There is no file at \`${line}\`. A path starts at the folder of your repository.`)
    return files
  })
  return [...new Set(paths)].map((path) => {
    const content = readFileSync(path)
    if (content.length === 0) throw new NotSent('file_empty', `\`${basename(path)}\` is empty.`)
    return { filename: basename(path), content: content.toString('base64') }
  })
}

/** The same email goes once in one attempt of a run. A re-run is a new attempt, so it sends again. */
function onceFor(env, email) {
  const { GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT } = env
  if (!GITHUB_RUN_ID) return randomUUID()
  const about = JSON.stringify([GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, email])
  return createHash('sha256').update(about).digest('hex')
}

async function send(email, key, once, call) {
  const body = JSON.stringify(email)
  for (let made = 1; ; made += 1) {
    try {
      return await attempt(body, key, once, call)
    } catch (error) {
      if (!error.again || made === ATTEMPTS) throw error
      await pause(error.after ?? 1000 * made)
    }
  }
}

async function attempt(body, key, once, call) {
  let response
  let text
  try {
    response = await call(API, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'Galantis-Client': CLIENT,
        'Idempotency-Key': once,
      },
      body,
      // Not followed: your key would travel to an address nobody gave.
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT),
    })
    text = await response.text()
  } catch {
    throw new NotSent('connection_failed', 'The API was not reached. Run this job again.', { again: true })
  }
  const answer = parsed(text)
  const { id, status, decision, error } = answer
  if (response.ok && id && ['queued', 'waiting_for_approval'].includes(status)) return { id, status }
  if (response.ok && status === 'refused')
    throw new NotSent(decision?.reason ?? 'refused', decision?.fix ?? 'Your console says why.', { docs: decision?.docs_url, id })
  const seconds = Number(response.headers.get('retry-after') ?? Number.NaN)
  const [detail] = error?.details ?? []
  const passes = response.status >= 500 || (response.status === 429 && seconds >= 0) || detail?.rule === 'idempotency_in_flight'
  throw new NotSent(
    detail?.rule ?? error?.code ?? 'answer_unreadable',
    error?.fix ?? error?.message ?? `The answer ${response.status} is not one of the API.`,
    { docs: error?.docs_url, again: passes && !(seconds > LONGEST_ASKED), after: seconds >= 0 ? seconds * 1000 : undefined },
  )
}

function parsed(text) {
  try {
    return JSON.parse(text) ?? {}
  } catch {
    return {}
  }
}

/** Gives the next steps `id` and `status`. What stands between the marks cannot start an output of its own. */
function output(env, { id, status }) {
  if (!env.GITHUB_OUTPUT) return
  const mark = randomUUID()
  const lines = Object.entries({ id, status }).map(([name, value]) => `${name}<<${mark}\n${value}\n${mark}\n`)
  appendFileSync(env.GITHUB_OUTPUT, lines.join(''))
}

const escaped = (text) => text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')
