import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, mock, test } from 'node:test'

import { Ajv2020 } from 'ajv/dist/2020.js'

import { run } from '../send.mjs'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
// The request of `POST /messages` in the API description.
const fits = new Ajv2020({ strict: false, validateFormats: false }).compile(JSON.parse(read('./schema.json')))

const ID = '018f3b1e-7c2a-7f10-9a5e-3c1d2b4a5f60'
const KEY = 'gk_live_secret'
const QUEUED = { status: 202, body: { id: ID, status: 'queued' } }
const folder = mkdtempSync(join(tmpdir(), 'send-email-action-'))
mkdirSync(join(folder, 'reports'))
writeFileSync(join(folder, 'reports', 'a.txt'), 'one')
writeFileSync(join(folder, 'reports', 'b.txt'), 'two')
writeFileSync(join(folder, 'empty.txt'), '')

let calls, answers, printed, outputs, turn = 0
const log = mock.method(console, 'log', () => {})
beforeEach(() => {
  calls = []
  answers = []
  log.mock.resetCalls()
  outputs = join(folder, `output-${(turn += 1)}`)
})

async function api(url, request) {
  const body = JSON.parse(request.body)
  calls.push({ url, headers: request.headers, body, redirect: request.redirect })
  assert.ok(fits(body), JSON.stringify(fits.errors))
  const answer = answers.shift() ?? QUEUED
  if (answer === 'cut') throw new TypeError(`fetch failed for ${request.headers.Authorization}`)
  return new Response(typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body), answer)
}

/** One step, with the environment as GitHub makes it. */
async function step(inputs = {}, env = {}) {
  const given = { key: KEY, from: 'CI <ci@news.yourshop.com>', to: 'team@yourshop.com', subject: 'Tests failed', text: 'Look.', ...inputs }
  const code = await run(
    {
      ...Object.fromEntries(Object.entries(given).map(([name, value]) => [`INPUT_${name.toUpperCase()}`, value])),
      GITHUB_OUTPUT: outputs,
      GITHUB_WORKSPACE: folder,
      GITHUB_REPOSITORY: 'yourshop/app',
      GITHUB_RUN_ID: '1001',
      GITHUB_RUN_ATTEMPT: '1',
      ...env,
    },
    api,
  )
  printed = log.mock.calls.map(({ arguments: [line] }) => line).join('\n')
  assert.ok(!printed.includes(KEY), 'the key was printed')
  return code
}
const written = () => Object.fromEntries([...readFileSync(outputs, 'utf8').matchAll(/^(\w+)<<(\S+)\n([^]*?)\n\2$/gm)].map(([, name, , value]) => [name, value]))
const once = (at) => calls[at].headers['Idempotency-Key']

test('one email goes, and the next step gets its id and status', async () => {
  assert.equal(await step(), 0)
  assert.deepEqual(calls[0].body, {
    channel: 'email', to: 'team@yourshop.com', from: 'CI <ci@news.yourshop.com>', subject: 'Tests failed', text: 'Look.', category: 'transactional',
  })
  assert.equal(calls[0].url, 'https://api.engine.galantis.com/api/v1/messages')
  assert.equal(calls[0].headers.Authorization, `Bearer ${KEY}`)
  assert.equal(calls[0].redirect, 'manual')
  assert.deepEqual(written(), { id: ID, status: 'queued' })
  assert.match(printed, new RegExp(ID))
})

test('the version it says is that of package.json', async () => {
  await step()
  assert.equal(calls[0].headers['Galantis-Client'], `github-action/${JSON.parse(read('../package.json')).version}`)
})

test('html, a category and an address behind a name', async () => {
  await step({ text: '', html: '<p>Look.</p>', category: 'authentication', to: 'The Team <team@yourshop.com>', from: '' })
  assert.deepEqual(calls[0].body, {
    channel: 'email', to: 'team@yourshop.com', subject: 'Tests failed', html: '<p>Look.</p>', category: 'authentication',
  })
})

test('files go by path and by pattern, each once', async () => {
  await step({ files: 'reports/b.txt\n\n  reports/*.txt\n' })
  const files = calls[0].body.attachments.map(({ filename, content }) => [filename, Buffer.from(content, 'base64').toString()])
  assert.deepEqual(files, [['b.txt', 'two'], ['a.txt', 'one']])
})

for (const [what, inputs, words] of [
  ['no key', { key: '' }, /key_missing: .*fork gets no secrets/],
  ['another key', { key: `x${KEY}` }, /key_invalid/],
  ['nobody in to', { to: ' ' }, /to_missing/],
  ['two people in to', { to: 'a@yourshop.com, b@yourshop.com' }, /to_single/],
  ['no subject', { subject: '' }, /subject_missing/],
  ['no words', { text: '\n' }, /content_missing/],
  ['a file that is not there', { files: 'reports/*.pdf' }, /file_missing: There is no file at `reports\/\*\.pdf`/],
  ['a folder', { files: 'reports' }, /file_missing/],
  ['an empty file', { files: 'empty.txt' }, /file_empty/],
])
  test(`${what} is an error before anything is sent`, async () => {
    assert.equal(await step(inputs), 1)
    assert.match(printed, /^::error title=Email not sent::/)
    assert.match(printed, words)
    assert.equal(calls.length, 0)
  })

test('a refusal fails the step, with our reason and the fix on one line', async () => {
  const decision = { reason: 'recipient_suppressed', fix: 'Stop sending.\n100% sure.', docs_url: 'https://www.galantis.com/engine' }
  answers.push({ status: 202, body: { id: ID, status: 'refused', decision } })
  assert.equal(await step(), 1)
  assert.equal(printed, '::error title=Email not sent::recipient_suppressed: Stop sending.%0A100%25 sure. https://www.galantis.com/engine')
  assert.deepEqual(written(), { id: ID, status: 'refused' })
})

test('a fault in the call gives its rule and fix', async () => {
  const error = { code: 'validation_failed', fix: 'Verify the domain.', details: [{ rule: 'sending_domain_unverified' }] }
  answers.push({ status: 422, body: { error } })
  assert.equal(await step(), 1)
  assert.match(printed, /sending_domain_unverified: Verify the domain\./)
  assert.equal(calls.length, 1)
})

test('what can pass is tried again under the same key', async () => {
  answers.push('cut', { status: 503, body: '<html>', headers: { 'Retry-After': '0' } })
  assert.equal(await step(), 0)
  assert.equal(calls.length, 3)
  assert.equal(new Set([once(0), once(1), once(2)]).size, 1)
})

test('without a connection the step fails, and says nothing of the key', async () => {
  answers.push('cut', 'cut', 'cut')
  assert.equal(await step(), 1)
  assert.match(printed, /connection_failed: The API was not reached/)
  assert.equal(calls.length, 3)
})

test('it stops after three, and does not wait for a quarter of an hour', async () => {
  const later = (seconds) => ({ status: 429, body: { error: { code: 'too_many_requests', fix: 'Wait.' } }, headers: { 'Retry-After': seconds } })
  answers.push(later('0'), later('0'), later('0'))
  assert.equal(await step(), 1)
  assert.equal(calls.length, 3)
  answers.push(later('900'))
  assert.equal(await step(), 1)
  assert.equal(calls.length, 4)
})

test('an answer that is not of our API is an error', async () => {
  answers.push({ status: 200, body: 'null' })
  assert.equal(await step(), 1)
  assert.match(printed, /answer_unreadable: The answer 200/)
})

test('the same email goes once in one attempt of a run', async () => {
  await step()
  await step()
  await step({}, { GITHUB_RUN_ATTEMPT: '2' })
  await step({}, { GITHUB_RUN_ID: '1002' })
  await step({ subject: 'Lint failed' })
  assert.equal(once(0), once(1))
  assert.equal(new Set(calls.map((_, at) => once(at))).size, 4)
  assert.match(once(0), /^[0-9a-f]{64}$/)
})

test('the README opens with the example, and names each input and output', () => {
  const [readme, action] = [read('../README.md'), read('../action.yml')]
  assert.ok(readme.includes(read('../examples/email-when-tests-fail.yml')))
  const names = [...action.matchAll(/^  (\w+):\n    description/gm)].map(([, name]) => name)
  assert.equal(names.length, 10)
  for (const name of names) assert.match(readme, new RegExp(`^\\|.*\`${name}\``, 'm'))
})
