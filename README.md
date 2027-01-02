[![Galantis Engine for GitHub Actions](https://raw.githubusercontent.com/GalantisHQ/galantis-engine-action/main/.github/cover.png)](https://www.galantis.com/engine/guides/github-actions-send-email)

# Galantis Engine for GitHub Actions

[![License: MIT](https://img.shields.io/badge/license-MIT-143cff)](LICENSE)

[Guide for GitHub Actions](https://www.galantis.com/engine/guides/github-actions-send-email) · [Documentation](https://www.galantis.com/engine/docs) · [Get an API key](https://console.engine.galantis.com/sign-up)

One step in your GitHub Actions workflow that emails you or your team with [Galantis Engine](https://www.galantis.com/engine), for example when the tests fail:

```yaml
name: Tests

on: push

permissions:
  contents: read

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
      - uses: actions/setup-node@v6
        with:
          node-version: 24
      - run: npm ci
      - run: npm test
      - name: Email us when the tests fail
        if: failure()
        uses: GalantisHQ/galantis-engine-action@v1
        with:
          key: ${{ secrets.GALANTIS_API_KEY }}
          from: CI <ci@news.yourshop.com>
          to: team@yourshop.com
          subject: Tests failed in ${{ github.repository }}
          text: |
            ${{ github.workflow }} failed on ${{ github.ref_name }}, after a push by ${{ github.actor }}.
            ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}
```

Make a key in the [console](https://console.engine.galantis.com), and keep it as the secret `GALANTIS_API_KEY` of your repository, under Settings > Secrets and variables > Actions. `from` is on a domain you verified there. The email goes through [Galantis Engine](https://www.galantis.com/engine), one API for email and WhatsApp.

To try it first, use a sandbox key and write to `delivered@test.galantisemail.com`: nothing leaves. [How the sandbox works](https://www.galantis.com/engine/sandbox)

## Test it on your own machine

```bash
git clone https://github.com/GalantisHQ/galantis-engine-action.git
cd galantis-engine-action
INPUT_KEY=gk_local INPUT_TO=team@example.com INPUT_SUBJECT="Tests failed" INPUT_TEXT="The tests failed on main." npx mocksend run --save mail -- node main.mjs
```

GitHub gives each input to the step as a name that starts with `INPUT_`, and here you do it yourself. Any key that starts with `gk_` will do. The email lands in [Mocksend by Galantis Engine](https://github.com/GalantisHQ/galantis-engine-mocksend), and nobody gets it. It stands in the folder `mail`.

## Inputs

| Input | What it is |
| --- | --- |
| `key` | Required. The API key of your project, from a secret |
| `to` | Required. One address: a person, or a group |
| `subject` | Required |
| `text`, `html` | What the email says. Give one of them, or both |
| `from` | One address, with or without a name. Left out, it is your default sender |
| `files` | One path or pattern per line, such as `reports/*.pdf`. Up to 20 files, 10 MB together. A line that finds nothing is an error |
| `category` | `transactional` if you leave it out. The others are `authentication` and `marketing` |

## Outputs

| Output | What it is |
| --- | --- |
| `id` | The id of the email. Your console and your webhooks know it by this |
| `status` | `queued`, which means that we took it, `refused`, or `waiting_for_approval` |

Give the step an `id`, such as `email`, and read `${{ steps.email.outputs.status }}`.

## A report with files

```yaml
- name: Email the report
  id: email
  uses: GalantisHQ/galantis-engine-action@v1
  with:
    key: ${{ secrets.GALANTIS_API_KEY }}
    from: Reports <reports@news.yourshop.com>
    to: ada@yourshop.com
    subject: The report of this week
    html: <p>Hi Ada, the report is with this email.</p>
    files: |
      reports/summary.pdf
      reports/*.csv
- run: echo "Email ${{ steps.email.outputs.id }} is ${{ steps.email.outputs.status }}"
```

The whole workflow is in [examples](examples).

## When an email does not go

The step fails, and its line on the page of the run says why and what to do:

```text
Email not sent: sending_domain_unverified: Verify a sending domain in Galantis, or write a from address on a domain that is verified.
```

Add `continue-on-error: true` to the step if your workflow goes on without the email. A run for a pull request from a fork gets no secrets from GitHub, so it has no key: use the action on a push, or on a schedule.

## Good to know

- **One email per run and attempt.** If the connection breaks, the step tries again, and the person still gets the email once. The same email from two jobs of one run goes once too. When you re-run a job, that is a new attempt, and it sends again.
- **Your key is not printed**, and it goes to our API alone.
- **Nothing is installed.** The action is plain JavaScript on Node 24, and you can read it in [send.mjs](send.mjs).
- On a runner of your own, port 443 is enough. The action doesn't use the mail ports.

## Work on the action

`npm ci --ignore-scripts`, then `npm test`. The tests run against a server on your own machine.

## Documentation and help

- [Galantis Engine for GitHub Actions](https://www.galantis.com/engine/guides/github-actions-send-email): how it works, with examples
- [Documentation](https://www.galantis.com/engine/docs) and [every error with its fix](https://www.galantis.com/engine/messaging/errors)
- For AI assistants and coding agents: [llms.txt](https://www.galantis.com/engine/llms.txt). Every page of the documentation is also there as Markdown: add `.md` to its address
- Questions: support@galantis.com, or [an issue on GitHub](https://github.com/GalantisHQ/galantis-engine-action/issues)

## License

[MIT](LICENSE). Galantis is a trade name of DigiFist BV, Antwerp, Belgium. GitHub is a trademark of its owner. This action is made by Galantis, not by GitHub.
