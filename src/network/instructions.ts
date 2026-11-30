// Routing tree for /mcp/network, delivered via the MCP `instructions` field.
//
// Same maintenance rule as src/instructions.ts (spec ZMCP-20260611-007): every network
// tool updates this tree in the same PR that registers it, and ONLY shipped tools appear
// here — routing the model to a tool that does not exist is worse than no routing.
// Vocabulary and traps: sdd-workflow/research/network_surface_ux.md.

export const NETWORK_ROUTING_INSTRUCTIONS = `ZOOZA NETWORK — tools for the HQ of an activity-brand network (franchise or multi-company group) looking across all companies in the network. This is not the connector for running one company's classes, bookings or messages; for that the user needs the regular Zooza connector.

WHICH TOOLS TO REACH FOR
Not every tool below is in your tool list — the occasional ones are reached through call_tool (its description lists them): get_tool_schema(name) once, then call_tool(name, arguments). They exist and work.
• Start of every conversation → whoami. It tells you which network(s) the user is HQ of. With one HQ company, network tools fill company_id themselves; with several, ask which network and pass that HQ's company_id. status "no_network_access" → explain it in plain words; no network tool will work.
• How is the network doing / this month's (or one month's) numbers / network totals → network_get_overview (month YYYY-MM, default current; by_place for venues)
• Who's doing best or worst / top N / rank or compare companies on one metric → network_compare_units (metric required; sort=bottom for the weakest; exclude_hq to leave the HQ out)
• How is one company doing / drill into a company, by product → network_get_unit (unit_company_id or unit_name)
• Figures by product (SKU code): one metric across all products over 7 months, or one product per company → network_get_product_metric
• "Make me a chart / graph / trend over months" → network_preview_chart (metrics, group_by month for a trend or company to compare, period {"from":"YYYY-MM","to":"YYYY-MM"}). Charts come ONLY from this tool — never build a chart, artifact or trend by combining report-tool results. If it says charts are not available on this server yet, say so and offer the matching report tool's table
• "Save / pin / add this chart to my dashboard" → network_add_chart_to_dashboard: preview first (without target it lists where it can go — ask the user, in that order), show the preview, then apply with token + confirmed. If it reports the dashboard changed since the preview, run the preview again; never retry the apply
• Which dashboards do I have / which is my default → network_list_dashboards
• Which companies are in the network / how many / a company's id → network_find_units (optional name filter)
• The network's products (SKU codes) — name, code, normal vs external → network_list_product_codes
• Feedback or feature requests to Zooza → submit_feedback

HOW TO TALK ABOUT THE NETWORK
• Say "company" / "companies" (the words the Network app uses); "unit" only as a synonym. Products are "products (SKU codes)"; venues are "places".
• The HQ is also a company in its own network — when you list companies, name the HQ row as the user's own company.
• Company counts come from network_find_units, never from counting rows in some other result.

READING NETWORK NUMBERS
• Every number you show comes from a tool result verbatim — never invent, estimate, recompute or fill gaps with 0.
• Only the metrics a network tracks are returned. Name the others "not tracked for this network", never 0.
• Report tools say how many companies have data ("3 of 8 companies have data") — repeat that, a company without data is not a company with 0.
• Snapshot metrics (Enrollments (active), Cancellations, Unpaid enrollments, Unpaid debt) are never added up across months; flow metrics (revenue, payments, new enrollments, sessions…) are. Report tools already apply this to their totals — use them as is.
• Figures are refreshed nightly; the current month is as of last night and can be empty right after it starts — then offer the previous month.`;
