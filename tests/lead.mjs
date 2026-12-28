// Read before the action by `live.mjs` alone. The address of the API stands fixed in the action, so its call
// is led to the test environment here, and a call to any other address stops the step.
const { fetch } = globalThis
const OURS = 'https://api.engine.galantis.com/'

globalThis.fetch = (address, request) => {
  if (!String(address).startsWith(OURS)) {
    console.log(`::error::A call to another address: ${new URL(address).host}`)
    process.exit(1)
  }
  return fetch(new URL(String(address).slice(OURS.length), process.env.LEAD_TO), request)
}
