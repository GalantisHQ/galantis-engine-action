// The action against the real API, on a test environment, with a sandbox key. Not part of `npm test`.
//   GALANTIS_TEST_KEY=... GALANTIS_TEST_API=https://<host of a test environment> npm run live
// Each step is a process of its own, as GitHub starts it: `main.mjs`, its inputs in the environment and
// a file for its outputs. It stops before the first email when the key is not a sandbox key, refuses the
// address of production, writes only to the sandbox's own recipients and never prints the key.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const stop = (words) => {
  console.error(words)
  process.exit(1)
}
const { GALANTIS_TEST_KEY: key = '', GALANTIS_TEST_API: api = '', PATH } = process.env
if (!key || !URL.canParse(api)) stop('Set GALANTIS_TEST_KEY to a sandbox key, and GALANTIS_TEST_API to the address of a test environment.')
const { origin, hostname } = new URL(api)
if (/(^|\.)galantis\.com$/.test(hostname) && !/(^|-|\.)(dev|staging)\./.test(hostname)) stop('This is the address of production. Name a test environment.')

// The action does not tell whose key it is, so this one question is asked beside it.
const asked = await fetch(`${origin}/api/v1/auth/credential`, { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' }, redirect: 'error' })
const { environment } = await asked.json().catch(() => ({}))
if (environment !== 'sandbox') stop(asked.ok ? `The key is a ${environment} key. This check sends with a sandbox key alone.` : `The key did not get in: ${asked.status}. Nothing was sent.`)

let red = 0
const hold = (what, work) => {
  let yes = false
  let seen
  try {
    ;[yes, seen] = work()
  } catch (error) {
    seen = String(error)
  }
  if (!yes) red += 1
  console.log(`${yes ? 'green' : 'RED  '}  ${what}: ${JSON.stringify(seen).replaceAll(key, '(key)')}`.slice(0, 300))
}

const file = (path) => fileURLToPath(new URL(path, import.meta.url))
const folder = mkdtempSync(join(tmpdir(), 'send-email-action-live-'))
writeFileSync(join(folder, 'report.txt'), 'A file of the live check.')
writeFileSync(join(folder, 'numbers.csv'), 'check,answer\nlive,yes\n')
const stamp = Date.now()
let turn = 0

/** One step of a workflow: how it ended, what the page of the run shows, and what the next step gets. */
function step(inputs, attempt = 1) {
  const outputs = join(folder, `output-${(turn += 1)}`)
  writeFileSync(outputs, '')
  // GitHub fills in the default of `category` from action.yml, and leaves an input that nobody gave empty.
  const given = { key, from: '', to: 'delivered@test.galantisemail.com', subject: `GitHub Action live check ${stamp}`, text: 'A check of the action for GitHub.', html: '', files: '', category: 'transactional', ...inputs }
  const { status, stdout, stderr } = spawnSync(process.execPath, ['--import', file('./lead.mjs'), file('../main.mjs')], {
    cwd: folder,
    encoding: 'utf8',
    timeout: 180_000,
    env: {
      PATH,
      LEAD_TO: origin,
      ...Object.fromEntries(Object.entries(given).map(([name, value]) => [`INPUT_${name.toUpperCase()}`, value])),
      GITHUB_ACTIONS: 'true',
      GITHUB_OUTPUT: outputs,
      GITHUB_WORKSPACE: folder,
      GITHUB_REPOSITORY: 'yourshop/live-check',
      GITHUB_RUN_ID: String(stamp),
      GITHUB_RUN_ATTEMPT: String(attempt),
    },
  })
  const next = Object.fromEntries([...readFileSync(outputs, 'utf8').matchAll(/^(\w+)<<(\S+)\n([^]*?)\n\2$/gm)].map(([, name, , value]) => [name, value]))
  return { ended: status, said: `${stdout}${stderr}`.trim(), ...next }
}

let first
hold('a step sends an email, and gives its id and status to the next', () => {
  first = step({})
  return [first.ended === 0 && first.status === 'queued' && Boolean(first.id), first]
})
hold('the same step in the same attempt sends nothing new', () => {
  const again = step({})
  return [again.ended === 0 && again.id === first.id, again]
})
hold('a run that is started again sends again', () => {
  const again = step({}, 2)
  return [again.ended === 0 && Boolean(again.id) && again.id !== first.id, again]
})
hold('a sender, html and two files go along', () => {
  const sent = step({ from: 'CI <ci@example.com>', html: '<p>A check of the action for GitHub.</p>', files: 'report.txt\n*.csv' })
  return [sent.ended === 0 && sent.status === 'queued', sent]
})
hold('a suppressed address makes the step red, with the reason and what to do', () => {
  const refused = step({ to: 'suppressed@test.galantisemail.com' })
  return [refused.ended === 1 && refused.status === 'refused' && /^::error title=Email not sent::recipient_suppressed: \S/.test(refused.said), refused]
})
hold('a key nobody knows makes the step red, and says so', () => {
  const refused = step({ key: 'gk_nobody.knows-this' })
  return [refused.ended === 1 && refused.id === undefined && /^::error title=Email not sent::\w+: \S/.test(refused.said) && !refused.said.includes('answer_unreadable'), refused]
})

console.log(red ? `${red} red` : 'All green. Not in here: whether an email arrives, which the action does not read, a sender on a domain of your own, and GitHub itself.')
process.exitCode = red ? 1 : 0
