/**
 * The confirmation card view — one self-contained HTML document served as the
 * `ui://zooza/confirm-card` MCP App resource (spec ZMCP-20261116-001).
 *
 * Why no @modelcontextprotocol/ext-apps: v2 needs zod 4.2 + SDK v2 (this repo is
 * zod 3.25 / SDK 1.x), and the old v1 path needed an esbuild step. The App bridge
 * is a small JSON-RPC-over-postMessage protocol; the ~120 lines below speak the
 * parts the card uses: ui/initialize, tool-result, host-context-changed, tools/call,
 * ui/update-model-context, size-changed. Method names and the hostContext shape
 * follow ext-apps 2.0.4 `spec.types.d.ts` (LATEST_PROTOCOL_VERSION 2026-01-26).
 *
 * Styling is the Zooza web app's Z2 system (zooza-css): tokens from
 * `_shared/_presets.scss:69-146` (light) and the `z_dark_tokens` mixin
 * (`:304-387`, dark), button `_components/_button.scss`, card
 * `_components/_card.scss`, badge `_badge.scss:85-121`, notice `_notice.scss`,
 * key/value `_dl.scss`. Theme follows the HOST (hostContext.theme, live via
 * host-context-changed) — not the OS: `prefers-color-scheme` inside the iframe
 * reflects the OS, which can disagree with Claude's own light/dark setting. The
 * media query is only the fallback for hosts that send no theme.
 *
 * No network: everything is inline, so the sandbox needs no CSP allowances.
 * The JS below avoids backticks and "${" so it can live in this template literal.
 */

import { CHART_CSS, CHART_I18N_EN, CHART_JS } from "../chart/view-js.js";
import { Z2_CSS } from "../z2.generated.js";

const LOGO_Z =
  '<svg class="logo" viewBox="20 14 74 104" width="18" height="26" aria-hidden="true"><path fill="currentColor" d="M66.2,83.3l23.5-2.9v17.4l-65.9,17.9l40.8-68.4L31.4,43V17l60.1,16.6L66.2,83.3z"/></svg>';

/* Tokens for the card-specific layout below. Values = Z2 (light `_presets.scss:69-146`,
   dark `z_dark_tokens` `:304-387`). Kept in BOTH style modes: the layout parts
   (.changes, .money, .items…) are ours, not Z2 components, so they need tokens even
   when the real Z2 bundle is loaded from the CDN. */
const BASE_CSS = /* css */ `
:root{
  --z-accent:#FA6900;--z-accent-strong:#b36325;--z-accent-tint:#fce7d5;--z-on-accent:#fff;
  --m-surface:#fff;--m-header:#E0E4CC;--m-cell:#f2f5e5;--m-border:#E0E4CC;
  --m-text:rgb(25,25,25);--m-muted:#959886;--m-dd:rgb(25,25,25);--m-label:#6A6C61;
  --m-success:#0cc429;--m-warning:#ffbf00;--m-danger:#ff3000;
  --m-notice:#ff8000;--m-notice-tint:#fce7d5;--m-info:#3aa39d;--m-info-tint:#f0f5f3;
  --m-btn-bg:#fff;--m-subtle-border:rgba(149,152,134,.35);--m-subtle-hover:#F2F5E5;
  --m-shadow:0 2.2px 3.6px rgba(0,0,0,.024),0 6px 10px rgba(0,0,0,.035);
  --m-font:'DM Sans',system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
  color-scheme:light;
}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){
  --z-accent:#FF8C42;--z-accent-strong:#C76521;--z-accent-tint:rgba(255,140,66,.12);
  --m-surface:rgb(25,25,25);--m-header:#545550;--m-cell:#2A2C28;--m-border:#3C3F3A;
  --m-text:rgb(230,230,230);--m-dd:#D4D6D8;--m-label:#B9BCA9;
  --m-notice:#ffa64d;--m-notice-tint:rgba(255,128,0,.14);--m-info:#5c9794;--m-info-tint:rgba(58,163,157,.10);
  --m-btn-bg:#3C3F3A;--m-subtle-border:#76796A;--m-subtle-hover:#2A2C28;--m-shadow:none;color-scheme:dark;
}}
:root[data-theme="dark"]{
  --z-accent:#FF8C42;--z-accent-strong:#C76521;--z-accent-tint:rgba(255,140,66,.12);
  --m-surface:rgb(25,25,25);--m-header:#545550;--m-cell:#2A2C28;--m-border:#3C3F3A;
  --m-text:rgb(230,230,230);--m-dd:#D4D6D8;--m-label:#B9BCA9;
  --m-notice:#ffa64d;--m-notice-tint:rgba(255,128,0,.14);--m-info:#5c9794;--m-info-tint:rgba(58,163,157,.10);
  --m-btn-bg:#3C3F3A;--m-subtle-border:#76796A;--m-subtle-hover:#2A2C28;--m-shadow:none;color-scheme:dark;
}
html,body{margin:0;background:transparent!important;height:auto!important}
body{font-family:var(--m-font);color:var(--m-text);padding:2px 2px 6px}
.hidden{display:none!important}
.z2.card{max-width:620px;overflow:hidden}
.card_header{display:flex!important;align-items:center;gap:10px}
.logo{color:var(--z-accent);flex:none;display:block}
.head-text{min-width:0;flex:1}
.card_header h3{margin:0}
.sub{font-size:12px;color:var(--m-label);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mcp_body{padding:12px 14px;display:flex;flex-direction:column;gap:12px}
.mcp_body .notice{margin:0}
.card_actions{display:flex!important;flex-wrap:wrap;align-items:center;gap:8px;border-top:1px solid var(--m-border)}
.timer{font-size:12px;color:var(--m-muted);margin-right:auto}
.summary{font-size:13px;white-space:pre-wrap;word-break:break-word}
.sec{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;color:var(--m-label);margin:0 0 4px}
.changes{border:1px solid var(--m-border);border-radius:12px;overflow:hidden}
.grp{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;color:var(--m-label);background:var(--m-cell);padding:5px 12px}
.chg{display:grid;grid-template-columns:minmax(90px,30%) 1fr;gap:4px 12px;padding:7px 12px;align-items:baseline;font-size:13px}
.chg+.chg,.grp+.chg{border-top:1px solid var(--m-border)}
.chg .k{color:var(--m-muted);font-size:12px}
.chg .v{display:flex;flex-wrap:wrap;gap:6px;align-items:baseline}
.old{text-decoration:line-through;color:var(--m-muted)}
.arr{color:var(--z-accent);font-weight:700}
.new{font-weight:700}
.cnote{font-size:11px;color:var(--m-muted)}
.money{border-radius:12px;background:var(--z-accent-tint);padding:10px 12px}
.money .total{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}
.money .amt{font-size:22px;font-weight:700;color:var(--z-accent);font-variant-numeric:tabular-nums}
.money .lbl{font-size:12px;color:var(--m-label)}
.money .rows{margin-top:6px;display:grid;grid-template-columns:1fr auto;gap:2px 12px;font-size:12px}
.money .rows span:nth-child(2n){text-align:right;font-variant-numeric:tabular-nums;font-weight:600}
.money .sent{margin-top:6px;font-size:12px}
.items{display:flex;flex-direction:column;border:1px solid var(--m-border);border-radius:12px;overflow:hidden}
.item{display:flex;justify-content:space-between;gap:12px;padding:6px 12px;font-size:12.5px}
.item+.item{border-top:1px solid var(--m-border)}
.item .d{color:var(--m-muted);text-align:right}
.more{padding:6px 12px;font-size:12px;color:var(--m-muted);border-top:1px solid var(--m-border)}
.effects{display:flex;flex-wrap:wrap;gap:6px}
.link{display:flex;gap:8px;align-items:center;font-size:12.5px;word-break:break-all}
.link a{color:var(--z-accent);text-decoration:none}
button.z2.mcp_danger{background:var(--m-danger);border-color:var(--m-danger);color:#fff}
.spin{display:inline-block;width:12px;height:12px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:s .8s linear infinite}
@keyframes s{to{transform:rotate(360deg)}}
@media (max-width:420px){.chg{grid-template-columns:1fr}.card_actions button{flex:1}}
.z2.card.ztable{max-width:none}
.tbl_tools{display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:10px 14px;border-bottom:1px solid var(--m-border)}
.tbl_search{flex:1 1 180px;min-width:140px;font:inherit;font-size:13px;padding:6px 12px;border-radius:50px;border:1px solid var(--m-subtle-border);background:transparent;color:var(--m-text);outline:none}
.tbl_search:focus{border-color:var(--z-accent)}
button.z2.chip{font-size:12px;min-height:26px;padding:2px 10px}
button.z2.chip.on{border-color:var(--z-accent);color:var(--z-accent);background:var(--z-accent-tint)}
.tbl_wrap{overflow-x:auto}
table.tbl{width:100%;border-collapse:collapse;font-size:13px}
.tbl th{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;color:var(--m-label);text-align:left;padding:8px 10px;background:var(--m-cell);cursor:pointer;white-space:nowrap;user-select:none}
.tbl th.act{cursor:default}
.tbl td{padding:8px 10px;border:0!important;border-top:1px solid var(--m-border)!important;vertical-align:top}
.z2 .tbl .badge{white-space:nowrap!important;word-break:keep-all!important;overflow-wrap:normal!important;width:max-content;max-width:none!important}
.ztable{width:100%}
.tbl tr:hover td{background:color-mix(in srgb,var(--z-accent) 5%,transparent)}
.tbl .num{text-align:right;font-variant-numeric:tabular-nums}
.tbl .main{font-weight:600}
.tbl .subl{font-size:11.5px;color:var(--m-muted)}
.tbl .neg{color:var(--m-danger)}
.tbl td.act{white-space:nowrap;text-align:right;width:1%}
button.z2.mini{min-height:24px;min-width:24px;padding:0 7px;font-size:12px;margin-left:4px}
.tbl td.empty{text-align:center;color:var(--m-muted);padding:16px}
.z2 .badge.badge_info{color:var(--m-info);background:color-mix(in srgb,var(--m-info) 13%,transparent);border-color:color-mix(in srgb,var(--m-info) 38%,transparent)}
`;

/* Inline copy of the Z2 COMPONENTS the card uses, under Z2's own selectors, for
   `inline` style mode (no network). In `cdn` mode this block is dropped and the
   real bundle supplies them: card `_card.scss:1-39,205-293`, button
   `_button.scss:6-104,223-246`, badge `_badge.scss:85-121`, notice
   `_notice.scss:3-34`, dl `_dl.scss:7-60`. */
const Z2_INLINE_CSS = /* css */ `
body.z2{font-size:13px;line-height:1.5}
.z2.card{border:1px solid var(--m-border);border-radius:20px;background:var(--m-surface);box-shadow:var(--m-shadow)}
.z2 .card_header{padding:10px 14px;background:var(--m-header)}
.z2 .card_header h3{font-size:15px;font-weight:700;line-height:1.3}
.z2 .card_actions{padding:10px 14px}
dl.z2{display:grid;grid-template-columns:auto 1fr;margin:0}
dl.z2 dt,dl.z2 dd{margin:0;padding:6px 0}
dl.z2 dt:not(:first-of-type),dl.z2 dd:not(:first-of-type){border-top:1px solid var(--m-border)}
dl.z2 dt{font-size:12px;font-weight:300;text-transform:uppercase;color:var(--m-muted);padding-right:16px}
dl.z2 dd{text-align:right;font-weight:600;font-variant-numeric:tabular-nums;color:var(--m-dd);word-break:break-word}
.z2 .badge{display:inline-flex;align-items:center;gap:4px;font-size:11px;font-weight:600;padding:2px 8px;border-radius:999px;border:1px solid;white-space:nowrap;flex:none}
.z2 .badge.badge_accent{color:var(--z-accent);background:color-mix(in srgb,var(--z-accent) 13%,transparent);border-color:color-mix(in srgb,var(--z-accent) 40%,transparent)}
.z2 .badge.badge_success{color:var(--m-success);background:color-mix(in srgb,var(--m-success) 14%,transparent);border-color:color-mix(in srgb,var(--m-success) 42%,transparent)}
.z2 .badge.badge_warning{color:var(--m-notice);background:color-mix(in srgb,var(--m-warning) 15%,transparent);border-color:color-mix(in srgb,var(--m-warning) 45%,transparent)}
.z2 .badge.badge_danger{color:var(--m-danger);background:color-mix(in srgb,var(--m-danger) 13%,transparent);border-color:color-mix(in srgb,var(--m-danger) 40%,transparent)}
.z2 .badge.badge_neutral{color:var(--m-muted);background:color-mix(in srgb,currentColor 7%,transparent);border-color:color-mix(in srgb,currentColor 20%,transparent)}
.z2 .notice{padding:8px 12px;border-radius:12px;border-left:3px solid var(--m-notice);background:var(--m-notice-tint);font-size:12.5px}
.z2 .notice.notice_info{border-left-color:var(--m-info);background:var(--m-info-tint)}
.z2 .notice.notice_error{border-left-color:var(--m-danger);background:color-mix(in srgb,var(--m-danger) 10%,transparent)}
button.z2{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:32px;padding:5px 16px;border-radius:50px;border:1px solid var(--z-accent);background:var(--m-btn-bg);color:var(--z-accent);font:inherit;font-weight:700;line-height:1.4;cursor:pointer;white-space:nowrap}
button.z2:hover{border-color:var(--z-accent-strong)}
button.z2:focus-visible{outline:2px solid var(--z-accent);outline-offset:2px}
button.z2.primary{background:var(--z-accent);color:var(--z-on-accent)}
button.z2.primary:hover{background:var(--z-accent-strong);border-color:var(--z-accent-strong)}
button.z2.subtle{background:transparent;color:var(--m-text);border-color:var(--m-subtle-border);font-weight:400}
button.z2.subtle:hover{background:var(--m-subtle-hover);border-color:var(--z-accent);color:var(--z-accent)}
button.z2:disabled{opacity:.55;cursor:default}
`;

const JS = /* js */ `
(function(){
"use strict";
var KIND="zooza.confirm_card";
var I18N={
 en:{
  pending:"Awaiting confirmation",applying:"Applying…",applied:"Done",partial:"Partly done",error:"Failed",expired:"Expired",dismissed:"Dismissed",second:"Needs one more confirmation",
  cancel:"Cancel",retry:"Try again",expires_in:"Valid for {m} min",expires_soon:"Valid for under a minute",
  expired_msg:"This preview is no longer valid. Ask Claude for a new preview.",dismissed_msg:"Nothing was written.",
  ok_count:"{n} done",failed_count:"{n} failed",more:"+{n} more",estimate:"approx.",recipients_estimate:"Recipient count is an estimate",
  "apply.save":"Confirm changes","apply.add":"Add sessions","apply.cancel_sessions":"Cancel sessions","apply.create":"Create link","apply.issue":"Issue invoices","apply.copy":"Copy booking","apply.move":"Move booking","apply.assign":"Assign plan","apply.send":"Send",
  classes_update_course_settings:"Update programme settings",sessions_update:"Update sessions","sessions_update.add":"Add sessions",sessions_cancel:"Cancel sessions",classes_add_share_link:"Create share link",payments_send_invoice:"Issue invoices",bookings_copy_booking:"Copy booking","bookings_copy_booking.move":"Move booking",payments_add_plan:"Assign payment plan",classes_update:"Update class",setup_update_course_templates:"Update programme templates",comms_send_message:"Send message",trainers_add_helpers:"Update helpers",
  sessions:"Sessions",recipients:"Recipients",skipped:"Skipped",changes:"Changes",details:"Details",
  clients_affected:"Clients affected",reason:"Reason",public_reason:"Reason for clients",replacement:"Replacement date",link_expires:"Link expires",status:"Status",start:"Start",free_places:"Free places",sessions_remaining:"Sessions left",instalments:"Instalments",sessions_affected:"Sessions affected",session_scope:"Sessions",resulting_count:"Templates after",subject:"Subject",classification:"Type",scheduled_for:"Scheduled for",classes:"Classes",trainers:"Trainers",
  total:"total",target_will_owe_total:"client will owe",currently_owed:"Currently owed",already_paid:"Already paid",target_class_price_total:"Target class price",target_registration_fee:"Registration fee",
  email_clients:"Emails clients",no_email:"No email to clients",invoice_issued:"Issues accounting documents",replaces_plan:"Replaces the current plan",
  attached:"attached",detached:"detached",add:"add",remove:"remove",already_on_class:"already on class",unchanged:"unchanged",cascades:"also changes sessions",link:"Link",
  ctx_applied:"The operator clicked Confirm on the Zooza card for {tool}. The change is APPLIED — do not call {tool} with this token again. Result: {r}",
  ctx_dismissed:"The operator dismissed the {tool} preview on the Zooza card. Do not apply it unless they ask again.",
  ctx_second:"The operator confirmed {tool} on the Zooza card; it needs one more approval for a large send. Result: {r}"
 },
 sk:{
  pending:"Čaká na potvrdenie",applying:"Vykonávam…",applied:"Hotovo",partial:"Čiastočne hotovo",error:"Nepodarilo sa",expired:"Platnosť vypršala",dismissed:"Zrušené",second:"Treba ešte jedno potvrdenie",
  cancel:"Zrušiť",retry:"Skúsiť znova",expires_in:"Platí ešte {m} min",expires_soon:"Platí menej ako minútu",
  expired_msg:"Tento náhľad už neplatí. Požiadaj Clauda o nový náhľad.",dismissed_msg:"Nič sa nezapísalo.",
  ok_count:"{n} hotovo",failed_count:"{n} zlyhalo",more:"+{n} ďalších",estimate:"cca",recipients_estimate:"Počet príjemcov je odhad",
  "apply.save":"Potvrdiť zmeny","apply.add":"Pridať termíny","apply.cancel_sessions":"Zrušiť termíny","apply.create":"Vytvoriť odkaz","apply.issue":"Vystaviť faktúry","apply.copy":"Kopírovať rezerváciu","apply.move":"Presunúť rezerváciu","apply.assign":"Priradiť kalendár","apply.send":"Odoslať",
  classes_update_course_settings:"Upraviť nastavenia programu",sessions_update:"Upraviť termíny","sessions_update.add":"Pridať termíny",sessions_cancel:"Zrušiť termíny",classes_add_share_link:"Vytvoriť zdieľací odkaz",payments_send_invoice:"Vystaviť faktúry",bookings_copy_booking:"Kopírovať rezerváciu","bookings_copy_booking.move":"Presunúť rezerváciu",payments_add_plan:"Splátkový kalendár",classes_update:"Upraviť skupinu",setup_update_course_templates:"Šablóny programu",comms_send_message:"Odoslať správu",trainers_add_helpers:"Pomocní lektori",
  sessions:"Termíny",recipients:"Príjemcovia",skipped:"Preskočené",changes:"Zmeny",details:"Detaily",
  clients_affected:"Dotknutí klienti",reason:"Dôvod",public_reason:"Dôvod pre klientov",replacement:"Náhradný termín",link_expires:"Platnosť odkazu",status:"Stav",start:"Začiatok",free_places:"Voľné miesta",sessions_remaining:"Zostáva termínov",instalments:"Splátky",sessions_affected:"Dotknuté termíny",session_scope:"Termíny",resulting_count:"Šablón po zmene",subject:"Predmet",classification:"Typ",scheduled_for:"Naplánované na",classes:"Skupiny",trainers:"Lektori",
  total:"spolu",target_will_owe_total:"klient bude dlžiť",currently_owed:"Aktuálne dlží",already_paid:"Už zaplatené",target_class_price_total:"Cena cieľovej skupiny",target_registration_fee:"Registračný poplatok",
  email_clients:"Pošle e-mail klientom",no_email:"Klienti nedostanú e-mail",invoice_issued:"Vystaví účtovné doklady",replaces_plan:"Nahradí aktuálny kalendár",
  attached:"priradená",detached:"odobratá",add:"pridať",remove:"odobrať",already_on_class:"už v skupine",unchanged:"bez zmeny",cascades:"zmení aj termíny",link:"Odkaz"
 },
 cs:{
  pending:"Čeká na potvrzení",applying:"Provádím…",applied:"Hotovo",partial:"Částečně hotovo",error:"Nepodařilo se",expired:"Platnost vypršela",dismissed:"Zrušeno",second:"Je potřeba ještě jedno potvrzení",
  cancel:"Zrušit",retry:"Zkusit znovu",expires_in:"Platí ještě {m} min",expires_soon:"Platí méně než minutu",
  expired_msg:"Tento náhled už neplatí. Požádej Clauda o nový náhled.",dismissed_msg:"Nic se nezapsalo.",
  ok_count:"{n} hotovo",failed_count:"{n} selhalo",more:"+{n} dalších",estimate:"cca",recipients_estimate:"Počet příjemců je odhad",
  "apply.save":"Potvrdit změny","apply.add":"Přidat termíny","apply.cancel_sessions":"Zrušit termíny","apply.create":"Vytvořit odkaz","apply.issue":"Vystavit faktury","apply.copy":"Kopírovat rezervaci","apply.move":"Přesunout rezervaci","apply.assign":"Přiřadit kalendář","apply.send":"Odeslat",
  classes_update_course_settings:"Upravit nastavení programu",sessions_update:"Upravit termíny","sessions_update.add":"Přidat termíny",sessions_cancel:"Zrušit termíny",classes_add_share_link:"Vytvořit sdílený odkaz",payments_send_invoice:"Vystavit faktury",bookings_copy_booking:"Kopírovat rezervaci","bookings_copy_booking.move":"Přesunout rezervaci",payments_add_plan:"Splátkový kalendář",classes_update:"Upravit skupinu",setup_update_course_templates:"Šablony programu",comms_send_message:"Odeslat zprávu",trainers_add_helpers:"Pomocní lektoři",
  sessions:"Termíny",recipients:"Příjemci",skipped:"Přeskočeno",changes:"Změny",details:"Detaily",
  clients_affected:"Dotčení klienti",reason:"Důvod",public_reason:"Důvod pro klienty",replacement:"Náhradní termín",link_expires:"Platnost odkazu",status:"Stav",start:"Začátek",free_places:"Volná místa",sessions_remaining:"Zbývá termínů",instalments:"Splátky",sessions_affected:"Dotčené termíny",session_scope:"Termíny",resulting_count:"Šablon po změně",subject:"Předmět",classification:"Typ",scheduled_for:"Naplánováno na",classes:"Skupiny",trainers:"Lektoři",
  total:"celkem",target_will_owe_total:"klient bude dlužit",currently_owed:"Aktuálně dluží",already_paid:"Už zaplaceno",target_class_price_total:"Cena cílové skupiny",target_registration_fee:"Registrační poplatek",
  email_clients:"Pošle e-mail klientům",no_email:"Klienti nedostanou e-mail",invoice_issued:"Vystaví účetní doklady",replaces_plan:"Nahradí aktuální kalendář",
  attached:"přiřazena",detached:"odebrána",add:"přidat",remove:"odebrat",already_on_class:"už ve skupině",unchanged:"beze změny",cascades:"změní i termíny",link:"Odkaz"
 }
};
/* table strings (merged into I18N) */
var TI={
 en:{"table.bookings_find":"Bookings","table.clients":"Clients","table.classes_find_classes":"Classes","table.sessions_find_events":"Sessions","table.payments_find_orders":"Orders",
  "col.client":"Client","col.class":"Class","col.status":"Status","col.payment":"Payment","col.balance":"Balance","col.created":"Created","col.id":"ID","col.trainer":"Trainer","col.fill":"Booked","col.start":"Start","col.date":"Date","col.going":"Going","col.charged":"Charged",
  search:"Search…",all:"All",shown:"{n} of {t}",load_more:"Load more",loading:"Loading…",ask:"Ask Claude",open:"Open in Zooza",no_rows:"Nothing matches the filter.",
  registered:"Registered",guest:"Guest",waitlist:"Waitlist",canceled:"Cancelled",late:"Late",auto_unenrolled:"Auto-unenrolled",paid:"Paid",unpaid:"Unpaid",partially_paid:"Partly paid",overpaid:"Overpaid",no_debt:"No debt",active:"Active",inactive:"Inactive",archive:"Archived",scheduled:"Scheduled",unplanned:"Cancelled",finished:"Done",pending_o:"Pending",new:"New",completed:"Completed",deleted:"Deleted",
  trial_not_started:"Trial – not started",trial_started:"Trial",trial_ended:"Trial ended",trial_won:"Trial → booked",trial_lost:"Trial lost"},
 sk:{"table.bookings_find":"Registrácie","table.clients":"Klienti","table.classes_find_classes":"Skupiny","table.sessions_find_events":"Termíny","table.payments_find_orders":"Objednávky",
  "col.client":"Klient","col.class":"Skupina","col.status":"Stav","col.payment":"Platba","col.balance":"Zostatok","col.created":"Vytvorené","col.id":"ID","col.trainer":"Lektor","col.fill":"Obsadenosť","col.start":"Začiatok","col.date":"Dátum","col.going":"Prihlásení","col.charged":"Účtované",
  search:"Hľadať…",all:"Všetky",shown:"{n} z {t}",load_more:"Načítať ďalšie",loading:"Načítavam…",ask:"Opýtať sa Clauda",open:"Otvoriť v Zooze",no_rows:"Filtru nič nezodpovedá.",
  registered:"Registrovaný",guest:"Hosť",waitlist:"Čakací zoznam",canceled:"Zrušená",late:"Oneskorená",auto_unenrolled:"Auto-odhlásený",paid:"Zaplatené",unpaid:"Nezaplatené",partially_paid:"Čiastočne",overpaid:"Preplatok",no_debt:"Bez dlhu",active:"Aktívna",inactive:"Neaktívna",archive:"Archív",scheduled:"Naplánovaný",unplanned:"Zrušený",finished:"Prebehol",new:"Nová",completed:"Dokončená",deleted:"Zmazaná",
  trial_not_started:"Skúšobná – nezačala",trial_started:"Skúšobná",trial_ended:"Skúšobná skončila",trial_won:"Skúšobná → registrácia",trial_lost:"Skúšobná – neprihlásil sa"},
 cs:{"table.bookings_find":"Registrace","table.clients":"Klienti","table.classes_find_classes":"Skupiny","table.sessions_find_events":"Termíny","table.payments_find_orders":"Objednávky",
  "col.client":"Klient","col.class":"Skupina","col.status":"Stav","col.payment":"Platba","col.balance":"Zůstatek","col.created":"Vytvořeno","col.id":"ID","col.trainer":"Lektor","col.fill":"Obsazenost","col.start":"Začátek","col.date":"Datum","col.going":"Přihlášení","col.charged":"Účtováno",
  search:"Hledat…",all:"Všechny",shown:"{n} z {t}",load_more:"Načíst další",loading:"Načítám…",ask:"Zeptat se Clauda",open:"Otevřít v Zooze",no_rows:"Filtru nic neodpovídá.",
  registered:"Registrovaný",guest:"Host",waitlist:"Čekací listina",canceled:"Zrušená",late:"Opožděná",auto_unenrolled:"Auto-odhlášený",paid:"Zaplaceno",unpaid:"Nezaplaceno",partially_paid:"Částečně",overpaid:"Přeplatek",no_debt:"Bez dluhu",active:"Aktivní",inactive:"Neaktivní",archive:"Archiv",scheduled:"Naplánovaný",unplanned:"Zrušený",finished:"Proběhl",new:"Nová",completed:"Dokončená",deleted:"Smazaná",
  trial_not_started:"Zkušební – nezačala",trial_started:"Zkušební",trial_ended:"Zkušební skončila",trial_won:"Zkušební → registrace",trial_lost:"Zkušební – nepřihlásil se"}
};
for(var tl in TI)for(var tk in TI[tl])I18N[tl][tk]=TI[tl][tk];
/* chart strings (ui/chart, ZMCP-20261123-001 §10) — English; other locales fall back to en */
var CI=${JSON.stringify(CHART_I18N_EN)};for(var ck in CI)I18N.en[ck]=CI[ck];

var lang="en",locale="en";
function t(k,vars){var s=(I18N[lang]&&I18N[lang][k])||I18N.en[k];if(s===undefined)return k;if(vars)for(var v in vars)s=s.split("{"+v+"}").join(String(vars[v]));return s;}
function tv(v){if(v===null||v===undefined)return"—";var s=String(v);return (I18N[lang]&&I18N[lang][s])||s;}

/* ── bridge: JSON-RPC 2.0 over postMessage to the host ─────────────────── */
var nextId=1,pending={};
function post(m){window.parent.postMessage(m,"*");}
function request(method,params){var id=nextId++;post({jsonrpc:"2.0",id:id,method:method,params:params||{}});return new Promise(function(res,rej){pending[id]={res:res,rej:rej};setTimeout(function(){if(pending[id]){delete pending[id];rej(new Error("timeout"));}},60000);});}
function notify(method,params){post({jsonrpc:"2.0",method:method,params:params||{}});}
window.addEventListener("message",function(ev){
 if(ev.source!==window.parent)return;var m=ev.data;if(!m||m.jsonrpc!=="2.0")return;
 if(m.id!==undefined&&!m.method){var p=pending[m.id];if(!p)return;delete pending[m.id];if(m.error)p.rej(new Error(m.error.message||"error"));else p.res(m.result);return;}
 if(m.method==="ui/notifications/tool-result")onToolResult(m.params||{});
 else if(m.method==="ui/notifications/host-context-changed")applyContext(m.params||{});
 else if(m.method==="ui/notifications/tool-cancelled"){}
 if(m.id!==undefined&&m.method)post({jsonrpc:"2.0",id:m.id,result:{}});
});

/* ── host context: theme, fonts, locale, which tool rendered us ─────────── */
var hostTool=null;
function applyContext(c){
 var root=document.documentElement;
 if(c.theme==="light"||c.theme==="dark"){root.setAttribute("data-theme",c.theme);}
 var vars=c.styles&&c.styles.variables;
 if(vars&&vars["--font-sans"])root.style.setProperty("--z-font",vars["--font-sans"]);
 if(typeof c.locale==="string"){locale=c.locale;var l=c.locale.slice(0,2).toLowerCase();lang=I18N[l]?l:"en";}
 if(c.toolInfo&&c.toolInfo.tool&&c.toolInfo.tool.name)hostTool=c.toolInfo.tool.name;
 if(state.p)render();else if(chv.p)renderChart();
}

/* ── state ───────────────────────────────────────────────────────────────── */
var state={p:null,busy:false,local:null,token:null,applyArgs:null};
var TABLE="zooza.table";
function tableOf(sc){if(!sc)return null;if(sc.kind===TABLE)return sc;if(sc.zooza_view&&sc.zooza_view.kind===TABLE)return sc.zooza_view;return null;}
function onToolResult(r){var sc=r.structuredContent;chv.p=null;if(sc&&sc.kind===CHART){state.p=null;tbl.p=null;chv.p=sc;renderChart();return;}var tb=tableOf(sc);if(tb){state.p=null;setTable(tb);return;}if(sc&&sc.kind===KIND)setPayload(sc);else{state.p=null;tbl.p=null;render();}}
function setPayload(p){
 if(p.token)state.token=p.token;
 if(p.apply_args)state.applyArgs=p.apply_args;
 state.p=p;state.local=null;render();
}

/* ── formatting ──────────────────────────────────────────────────────────── */
function money(n,cur){if(n===null||n===undefined)return"—";try{return cur?new Intl.NumberFormat(locale,{style:"currency",currency:cur}).format(n):new Intl.NumberFormat(locale,{minimumFractionDigits:2,maximumFractionDigits:2}).format(n);}catch(e){return String(n);}}
function h(tag,cls,kids){var el=document.createElement(tag);if(cls)el.className=cls;(kids||[]).forEach(function(k){if(k===null||k===undefined||k===false)return;el.append(typeof k==="string"?document.createTextNode(k):k);});return el;}
function minutesLeft(){var p=state.p;if(!p||!p.expires_at)return null;return Math.floor((Date.parse(p.expires_at)-Date.now())/60000);}

function phase(){return state.local||state.p.phase;}
function badge(){
 var ph=phase();
 var map={preview:["badge_accent","pending"],needs_second_confirm:["badge_warning","second"],applying:["badge_accent","applying"],applied:["badge_success","applied"],partial:["badge_warning","partial"],error:["badge_danger","error"],expired:["badge_warning","expired"],dismissed:["badge_neutral","dismissed"]};
 var b=map[ph]||map.preview;return h("span","badge "+b[0],[ph==="applying"?h("span","spin"):null,t(b[1])]);
}

function section(label,node){return h("div",null,[label?h("div","sec",[label]):null,node]);}

function render(){
 if(tbl.p){renderTable();return;}
 if(chv.p){renderChart();return;}
 var root=document.getElementById("root");root.replaceChildren();
 var p=state.p;if(!p){resize();return;}
 var ph=phase();
 var card=h("section","z2 card");
 var title=t(p.title_key)===p.title_key?p.title:t(p.title_key);
 card.append(h("div","card_header",[logo(),h("div","head-text",[h("h3",null,[title]),p.subtitle?h("div","sub",[p.subtitle]):null]),badge()]));
 var body=h("div","mcp_body");

 if(ph==="expired"){body.append(h("div","notice",[t("expired_msg")]));}
 else if(ph==="dismissed"){body.append(h("div","notice notice_info",[t("dismissed_msg")]));}
 else{
  if(p.error&&ph==="error")body.append(h("div","notice notice_error",[p.error.message]));
  if(p.result)body.append(resultBlock(p));
  if(p.summary)body.append(h("div","summary",[p.summary]));
  if(p.chart&&p.chart.kind===CHART)body.append(section(p.chart.title,chartBlock(p.chart)));
  if(p.money)body.append(moneyBlock(p.money));
  if(p.changes&&p.changes.length)body.append(section(t("changes"),changesBlock(p.changes)));
  if(p.facts&&p.facts.length){var dl=h("dl","z2");p.facts.forEach(function(f){dl.append(h("dt",null,[t(f.label)]),h("dd",null,[tv(f.value)]));});body.append(dl);}
  if(p.items&&p.items.rows&&p.items.rows.length)body.append(section(t(p.items.label)+" · "+(p.items.estimate?t("estimate")+" ":"")+p.items.total,itemsBlock(p.items)));
  var fx=(p.side_effects||[]).filter(function(s){return ph==="preview"||ph==="needs_second_confirm";});
  if(fx.length){var e=h("div","effects");fx.forEach(function(s){var key=s.text==="email_clients"&&!s.active?"no_email":s.text;e.append(h("span","badge "+(s.active?"badge_warning":"badge_neutral"),[t(key)]));});body.append(e);}
  (p.warnings||[]).forEach(function(w){body.append(h("div","notice",[w]));});
 }
 if(body.childNodes.length)card.append(body);

 var act=actions(p,ph);if(act)card.append(act);
 root.append(card);resize();
}

function logo(){var span=document.createElement("span");span.innerHTML=${JSON.stringify(LOGO_Z)};return span.firstChild;}

function changesBlock(list){
 var box=h("div","changes"),last=null;
 list.forEach(function(c){
  if(c.group&&c.group!==last){box.append(h("div","grp",[c.group]));last=c.group;}
  var v=h("span","v",[c.before!==null&&c.before!==undefined?h("span","old",[tv(c.before)]):null,c.before!==null&&c.before!==undefined?h("span","arr",["→"]):null,h("span","new",[tv(c.after)]),c.note?h("span","cnote",[tv(c.note)]):null]);
  box.append(h("div","chg",[h("span","k",[c.label]),v]));
 });return box;
}
function moneyBlock(m){
 var box=h("div","money",[h("div","total",[h("span","amt",[money(m.total,m.currency)]),m.label?h("span","lbl",[t(m.label)]):null])]);
 if(m.rows&&m.rows.length){var r=h("div","rows");m.rows.slice(0,8).forEach(function(x){r.append(h("span",null,[t(x.label)+(x.note?" · "+x.note:"")]),h("span",null,[money(x.amount,m.currency)]));});box.append(r);}
 if(m.sentence)box.append(h("div","sent",[m.sentence]));
 return box;
}
function itemsBlock(it){
 var box=h("div","items");
 it.rows.forEach(function(r){box.append(h("div","item",[h("span",null,[r.title]),r.detail?h("span","d",[r.detail]):null]));});
 var more=it.total-it.rows.length;if(more>0)box.append(h("div","more",[t("more",{n:more})]));
 return box;
}
function resultBlock(p){
 var r=p.result,box=h("div",null,[]);
 var line=h("div","effects",[h("span","badge badge_success",["✓ "+t("ok_count",{n:r.succeeded})]),r.failed?h("span","badge badge_danger",[t("failed_count",{n:r.failed})]):null]);
 box.append(line);
 (r.failures||[]).slice(0,5).forEach(function(f){box.append(h("div","notice notice_error",[(f.id?f.id+": ":"")+f.message]));});
 (r.links||[]).forEach(function(l){var a=h("a",null,[l.url]);a.href=l.url;a.target="_blank";a.rel="noopener";a.onclick=function(ev){ev.preventDefault();request("ui/open-link",{url:l.url}).catch(function(){});};box.append(h("div","link",[h("b",null,[t(l.label)+":"]),a]));});
 if(r.note)box.append(h("div","notice notice_info",[r.note]));
 return box;
}

function actions(p,ph){
 var live=ph==="preview"||ph==="needs_second_confirm"||ph==="applying"||(ph==="error"&&p.retryable&&state.token);
 if(!live)return null;
 var bar=h("div","card_actions");
 var m=minutesLeft();
 bar.append(h("span","timer",[m===null?"":(m<1?t("expires_soon"):t("expires_in",{m:m}))]));
 var cancel=h("button","z2 subtle",[t("cancel")]);cancel.type="button";cancel.disabled=state.busy;cancel.onclick=dismiss;
 var label=ph==="error"?t("retry"):t(p.apply_key||"apply.save");
 var go=h("button","z2 primary"+(p.severity==="destructive"?" mcp_danger":""),[state.busy?h("span","spin"):null,label]);
 go.type="button";go.disabled=state.busy;go.onclick=apply;
 bar.append(cancel,go);return bar;
}

/* ── table view ───────────────────────────────────────────────────────── */
var tbl={p:null,sort:null,q:"",chip:null,loading:false,body:null,foot:null,chips:null};
var TONE={success:"badge_success",warning:"badge_warning",danger:"badge_danger",info:"badge_info",neutral:"badge_neutral"};
function setTable(p){tbl.p=p;tbl.sort=null;tbl.q="";tbl.chip=null;renderTable();}
function statusCol(){var c=tbl.p.columns.filter(function(c){return c.type==="status";});return c.length?c[0]:null;}
function fmtDate(v,withTime){if(!v)return"—";var d=new Date(String(v).replace(" ","T"));if(isNaN(d))return String(v);try{return withTime?d.toLocaleString(locale,{day:"numeric",month:"numeric",year:"numeric",hour:"2-digit",minute:"2-digit"}):d.toLocaleDateString(locale);}catch(e){return String(v);}}
function cellText(c,r){var v=r.cells[c.key];if(c.type==="money")return money(v,tbl.p.currency);if(c.type==="date")return fmtDate(v,false);if(c.type==="datetime")return fmtDate(v,true);if(c.type==="status")return tv(v);return v===null||v===undefined?"—":String(v);}
function visibleRows(){
 var p=tbl.p,q=tbl.q.trim().toLowerCase(),sc=statusCol(),rows=p.rows.slice();
 if(tbl.chip!==null&&sc)rows=rows.filter(function(r){return String(r.cells[sc.key])===tbl.chip;});
 if(q)rows=rows.filter(function(r){for(var k in r.cells){var v=r.cells[k];if(v!==null&&v!==undefined&&(String(v).toLowerCase().indexOf(q)>=0||tv(v).toLowerCase().indexOf(q)>=0))return true;}return r.id.indexOf(q)>=0;});
 if(tbl.sort){var k=tbl.sort.key,d=tbl.sort.dir;rows.sort(function(a,b){var x=a.cells[k],y=b.cells[k];if(x===y)return 0;if(x===null||x===undefined)return 1;if(y===null||y===undefined)return -1;return (typeof x==="number"&&typeof y==="number"?x-y:String(x).localeCompare(String(y),locale,{numeric:true}))*d;});}
 return rows;
}
function renderTable(){
 var p=tbl.p,root=document.getElementById("root");root.replaceChildren();
 var card=h("section","z2 card ztable");
 var title=t(p.title_key)===p.title_key?p.title:t(p.title_key);
 tbl.foot=h("span","sub",[]);
 card.append(h("div","card_header",[logo(),h("div","head-text",[h("h3",null,[title]),tbl.foot])]));
 var tools=h("div","tbl_tools");
 var input=h("input","tbl_search");input.type="search";input.placeholder=t("search");input.value=tbl.q;
 input.oninput=function(){tbl.q=input.value;updateBody();};
 tools.append(input);
 var sc=statusCol();
 if(sc){var counts={};p.rows.forEach(function(r){var v=r.cells[sc.key];if(v!==null&&v!==undefined)counts[v]=(counts[v]||0)+1;});var keys=Object.keys(counts);
  if(keys.length>1){tbl.chips=h("div","effects");var mk=function(val,label){var b=h("button","z2 subtle chip"+(tbl.chip===val?" on":""),[label]);b.type="button";b.onclick=function(){tbl.chip=val;tbl.chips.querySelectorAll(".chip").forEach(function(x){x.classList.remove("on");});b.classList.add("on");updateBody();};return b;};
   tbl.chips.append(mk(null,t("all")+" · "+p.rows.length));keys.forEach(function(k){tbl.chips.append(mk(k,tv(k)+" · "+counts[k]));});tools.append(tbl.chips);}}
 card.append(tools);
 var wrap=h("div","tbl_wrap"),table=h("table","tbl"),thead=h("thead"),tr=h("tr");
 p.columns.forEach(function(c){var th=h("th",c.type==="money"||c.type==="number"?"num":null,[t(c.label_key)===c.label_key?c.label:t(c.label_key)]);
  if(tbl.sort&&tbl.sort.key===c.key)th.append(h("span","arr",[tbl.sort.dir>0?" ↑":" ↓"]));
  th.onclick=function(){tbl.sort=tbl.sort&&tbl.sort.key===c.key?(tbl.sort.dir>0?{key:c.key,dir:-1}:null):{key:c.key,dir:1};renderTable();};tr.append(th);});
 tr.append(h("th","act",[]));thead.append(tr);table.append(thead);
 tbl.body=h("tbody");table.append(tbl.body);wrap.append(table);card.append(wrap);
 (p.warnings||[]).forEach(function(w){card.append(h("div","mcp_body",[h("div","notice",[w])]));});
 var act=h("div","card_actions");act.append(h("span","timer",[]));
 if(p.truncated){var more=h("button","z2 primary",[tbl.loading?h("span","spin"):null,tbl.loading?t("loading"):t("load_more")]);more.type="button";more.disabled=tbl.loading;more.onclick=loadMore;act.append(more);}
 card.append(act);root.append(card);updateBody();
}
function updateBody(){
 var p=tbl.p,rows=visibleRows();tbl.body.replaceChildren();
 if(!rows.length){var td=h("td","empty",[t("no_rows")]);td.colSpan=p.columns.length+1;tbl.body.append(h("tr",null,[td]));}
 rows.forEach(function(r){
  var tr=h("tr");
  p.columns.forEach(function(c){
   var td=h("td",c.type==="money"||c.type==="number"?"num":null);
   if(c.type==="status"){var v=r.cells[c.key];if(v!==null&&v!==undefined)td.append(h("span","badge "+(TONE[(r.tone||{})[c.key]]||"badge_neutral"),[tv(v)]));}
   else{var main=h("div","main",[cellText(c,r)]);if(c.type==="money"&&typeof r.cells[c.key]==="number"&&r.cells[c.key]<0)main.classList.add("neg");td.append(main);if(c.sub_key&&r.cells[c.sub_key])td.append(h("div","subl",[String(r.cells[c.sub_key])]));}
   tr.append(td);});
  var acts=h("td","act");
  if(r.ask){var a=h("button","z2 subtle mini",["?"]);a.type="button";a.title=t("ask");a.onclick=function(){request("ui/message",{role:"user",content:[{type:"text",text:r.ask}]}).catch(function(){});};acts.append(a);}
  if(r.route&&p.app_url){var o=h("button","z2 subtle mini",["↗"]);o.type="button";o.title=t("open");o.onclick=function(){request("ui/open-link",{url:p.app_url+r.route}).catch(function(){});};acts.append(o);}
  tr.append(acts);tbl.body.append(tr);});
 tbl.foot.textContent=t("shown",{n:rows.length,t:p.total});
 resize();
}
function loadMore(){
 var p=tbl.p;if(!p||tbl.loading)return;tbl.loading=true;renderTable();
 var args={};var q=p.query||{};for(var k in q)args[k]=q[k];args.page=p.page+1;
 var call=hostTool==="call_tool"?{name:"call_tool",arguments:{name:p.tool,arguments:args}}:{name:p.tool,arguments:args};
 request("tools/call",call).then(function(r){
  tbl.loading=false;var nx=tableOf(r&&r.structuredContent);
  if(nx){p.rows=p.rows.concat(nx.rows);p.page=nx.page;p.truncated=nx.truncated;p.total=nx.total;}
  renderTable();
 }).catch(function(){tbl.loading=false;renderTable();});
}

${CHART_JS}
/* ── actions ─────────────────────────────────────────────────────────────── */
function resultText(r){return ((r&&r.content)||[]).filter(function(c){return c.type==="text";}).map(function(c){return c.text;}).join("\\n").slice(0,2000);}
function apply(){
 var p=state.p;if(!p||state.busy||!state.token)return;
 state.busy=true;state.local="applying";render();
 var args={token:state.token,confirmed:true};var extra=state.applyArgs||{};for(var k in extra)args[k]=extra[k];
 var call=hostTool==="call_tool"?{name:"call_tool",arguments:{name:p.tool,arguments:args}}:{name:p.tool,arguments:args};
 request("tools/call",call).then(function(r){
  state.busy=false;var sc=r&&r.structuredContent;
  if(sc&&sc.kind===KIND){setPayload(sc);}
  else{state.local=null;state.p=Object.assign({},p,{phase:"error",retryable:false,error:{code:"upstream",message:resultText(r)||"Unknown result"}});render();}
  var ph=state.p.phase;
  var key=ph==="needs_second_confirm"?"ctx_second":(ph==="applied"||ph==="partial")?"ctx_applied":null;
  if(key)request("ui/update-model-context",{content:[{type:"text",text:I18N.en[key].split("{tool}").join(p.tool).split("{r}").join(resultText(r))}]}).catch(function(){});
 }).catch(function(err){state.busy=false;state.local=null;state.p=Object.assign({},p,{phase:"error",retryable:true,error:{code:"upstream",message:String(err&&err.message||err)}});render();});
}
function dismiss(){
 var p=state.p;if(!p||state.busy)return;state.local="dismissed";render();
 request("ui/update-model-context",{content:[{type:"text",text:I18N.en.ctx_dismissed.split("{tool}").join(p.tool)}]}).catch(function(){});
}

/* ── expiry countdown ───────────────────────────────────────────────────── */
setInterval(function(){
 var p=state.p;if(!p||state.busy)return;var ph=phase();
 if((ph==="preview"||ph==="needs_second_confirm")&&p.expires_at&&Date.now()>Date.parse(p.expires_at)){state.local="expired";}
 if(ph==="preview"||ph==="needs_second_confirm")render();
},15000);

/* ── auto-height ─────────────────────────────────────────────────────────── */
var lastH=-1;
function resize(){var hgt=(state.p||tbl.p||chv.p)?Math.ceil(document.documentElement.getBoundingClientRect().height):0;if(hgt!==lastH){lastH=hgt;notify("ui/notifications/size-changed",{height:hgt});}}
if(typeof ResizeObserver!=="undefined")new ResizeObserver(resize).observe(document.body);

/* ── handshake ───────────────────────────────────────────────────────────── */
request("ui/initialize",{appInfo:{name:"zooza-confirm-card",version:"1.0.0"},appCapabilities:{},protocolVersion:"2026-01-26"})
 .then(function(r){applyContext((r&&r.hostContext)||{});notify("ui/notifications/initialized",{});})
 .catch(function(){notify("ui/notifications/initialized",{});});
})();
`;

/** Default Z2 bundle — same URL the Zooza web app loads in prod (`app/main.js:35-45`). */
export const Z2_CDN_DEFAULT = "https://cdn.zooza.sk/css/v2/v2_prod/style.css";

/**
 * Origins the `cdn` style mode needs, for `_meta.ui.csp.resourceDomains`: the bundle
 * itself (+ its icon fonts/assets), and DM Sans, which the bundle @imports from
 * Google Fonts (`zooza-css/_shared/_typography.scss:1`).
 */
export function z2CdnResourceDomains(cssUrl: string): string[] {
  return [new URL(cssUrl).origin, "https://fonts.googleapis.com", "https://fonts.gstatic.com"];
}

/**
 * - `bundled` (default): the real Z2 bundle, purged to our selectors at build time
 *   by scripts/compile-z2.ts, inlined. Z2 look, no network.
 * - `cdn`: <link> to the full bundle; needs the host to honour `_meta.ui.csp`.
 * - `inline`: the hand-copied Z2_INLINE_CSS above (no build step dependency).
 * BASE_CSS (tokens + card-only layout) is in every mode and comes LAST so its few
 * iframe overrides (transparent body, header flex) win over Z2's app-shell rules.
 */
export type CardStyleMode = { mode: "bundled" } | { mode: "inline" } | { mode: "cdn"; cssUrl: string };

export function confirmCardHtml(style: CardStyleMode = { mode: "bundled" }): string {
  const head =
    style.mode === "cdn"
      ? `<link rel="stylesheet" href="${style.cssUrl}" />\n<style>${BASE_CSS}${CHART_CSS}</style>`
      : style.mode === "bundled"
        ? `<style>${Z2_CSS}</style>\n<style>${BASE_CSS}${CHART_CSS}</style>`
        : `<style>${BASE_CSS}${CHART_CSS}${Z2_INLINE_CSS}</style>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Zooza</title>
${head}
</head>
<body class="z2">
<div id="root"></div>
<script>${JS}</script>
</body>
</html>
`;
}

/** Default (bundled) document — no network. */
export const CONFIRM_CARD_HTML = confirmCardHtml();
