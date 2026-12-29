# Zooza for Claude

Run your activity brand from Claude. This plugin connects Claude Code and Cowork to
your Zooza account: dance, language, swim, music and STEAM schools, sports clubs,
baby activity providers and franchise networks use Zooza for classes, bookings,
attendance and payments.

## What you can do

- See this week's sessions, take attendance and add session notes.
- Create a class with its full recurring schedule, edit classes and sessions, and roll
  classes over into a new term.
- Find bookings and unpaid amounts, capture enquiries as leads, set up instalment plans
  and issue invoices.
- Email clients using your templates and read their replies.
- Pull real numbers for reports: occupancy, attendance, unpaid amounts and revenue.

Every change is previewed first: nothing is created, edited, sent or cancelled until
you confirm. Claude only sees what your Zooza user can already access.

## Included

- **Skills:** create a new class step by step, set up your business vocabulary, check
  whether Zooza fits your business, send feedback to the Zooza team.
- **Command:** `/zooza-setup` teaches Claude what you call programmes, classes and
  sessions.
- **Connection** to the Zooza MCP server at `https://mcp.zooza.app/mcp`. On first use
  Claude asks you to sign in with your Zooza account. The plugin stores no credentials.

## Requirements

An active Zooza account. New to Zooza? Create one at https://signup.zooza.online.

## Links

- Documentation: https://www.zooza.online/mcp/
- Help: https://help.zooza.online
- Privacy policy: https://www.zooza.online/privacy-policy/
- Building your own app on Zooza: https://zooza.dev

## For developers

The plugin is published from the private zooza-mcp repository to
github.com/zooza-dev/zooza-mcp-server (plugin path `plugin`) after each production
release. In the private repository `plugin/.mcp.json` points at a local server
(`http://localhost:3001/mcp`); the published copy points at production. Test locally
with `claude --plugin-dir ./plugin`.
