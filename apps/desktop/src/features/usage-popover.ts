import { createHash } from "node:crypto";
import { quotaCopy } from "./usage-tray-i18n.js";

const script = String.raw`
const deviceSelect = document.getElementById('devices');
const reportsElement = document.getElementById('reports');
const content = document.getElementById('content');
let lastHeight = 0;
new ResizeObserver(() => {
  const height = content.scrollHeight;
  if (height > 0 && height !== lastHeight) {
    lastHeight = height;
    void window.aitQuota.resize(height).catch(() => {});
  }
}).observe(content);
let current = null;
let locale = initial.locale;
let copy = initial.copy;
function message(key, values = {}) {
  return copy[key].replace(/\{\{(\w+)\}\}/g, (_, name) => values[name]);
}
function localizeShell() {
  document.documentElement.lang = locale;
  document.documentElement.dir = locale === 'ar' ? 'rtl' : 'ltr';
  document.title = copy.widgetName;
  document.getElementById('title').textContent = copy.title;
  deviceSelect.setAttribute('aria-label', copy.selectDevice);
  document.querySelector('[data-action="refresh"]').textContent = copy.refresh;
}
localizeShell();
deviceSelect.add(new Option(copy.allDevices, ''));
deviceSelect.onchange = async () => {
  if (!current) return;
  const chosen = deviceSelect.value;
  current.selectedHostId = chosen || null;
  paint();
  try { await window.aitQuota.action('select-host', chosen); }
  catch { document.getElementById('updated').textContent = copy.saveFailed; }
};
document.getElementById('online').textContent = copy.loading;
document.getElementById('updated').textContent = copy.connecting;
function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text != null) node.textContent = text;
  return node;
}
function resetLabel(value) {
  const time = Date.parse(value || '');
  if (!Number.isFinite(time)) return copy.resetUnknown;
  if (time <= Date.now()) return copy.waiting;
  const minutes = Math.ceil((time - Date.now()) / 60000);
  if (minutes < 1440) {
    const duration = new Intl.DurationFormat(locale, {style:'short'}).format({hours: Math.floor(minutes / 60), minutes: minutes % 60});
    return message('resetsIn', {duration});
  }
  return message('resetsAt', {time: new Date(time).toLocaleString(locale, {month:'short', day:'numeric', hour:'2-digit', minute:'2-digit'})});
}
function paint() {
  if (!current) return;
  locale = current.locale;
  copy = current.copy;
  localizeShell();
  const stale = Date.now() - current.updatedAt > 300000;
  const numbers = new Intl.NumberFormat(locale);
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 });
  document.getElementById('online').textContent = message('online', {count: numbers.format(current.hostCount)});
  document.getElementById('updated').textContent = !current.updatedAt ? copy.connecting : stale ? copy.stale : message('updated', {time: new Date(current.updatedAt).toLocaleTimeString(locale)});
  const groups = new Map();
  for (const report of current.reports) {
    if (!groups.has(report.hostId)) groups.set(report.hostId, {name:report.hostName, reports:[]});
    groups.get(report.hostId).reports.push(report);
  }
  const selected = groups.has(current.selectedHostId) ? current.selectedHostId : '';
  deviceSelect.replaceChildren(new Option(copy.allDevices,''));
  const counts = new Map();
  groups.forEach(({name}) => counts.set(name, (counts.get(name) ?? 0) + 1));
  const seen = new Map();
  groups.forEach((group,id) => {
    const name = group.name;
    const index = (seen.get(name) ?? 0) + 1;
    seen.set(name, index);
    if (counts.get(name) > 1) group.name = name + ' (' + numbers.format(index) + ')';
    deviceSelect.add(new Option(group.name,id));
  });
  deviceSelect.value = selected;
  reportsElement.replaceChildren();
  if (!current.reports.length) reportsElement.append(element('div','empty',current.updatedAt ? copy.empty : copy.loading));
  if (current.pinnedId && !current.reports.some(report => report.id === current.pinnedId)) {
    const notice = element('div','empty',copy.pinnedOffline);
    const clear = element('button','',copy.unpin);
    clear.onclick = () => window.aitQuota.action('pin','');
    notice.append(clear);
    reportsElement.append(notice);
  }
  for (const [id,group] of groups) {
    if (selected && id !== selected) continue;
    const device = element('section','device-group');
    if (!selected) device.append(element('h2','device-name',group.name));
    for (const report of group.reports) device.append(renderReport(report));
    reportsElement.append(device);
  }
  function renderReport(report) {
    const section = element('section','report');
    if (report.providerName) {
      const header = element('div','row');
      const identity = element('div','identity');
      identity.append(element(selected ? 'h2' : 'h3','provider-name',report.providerName));
      if (report.plan) identity.append(element('span','plan',report.plan));
      const pin = element('button','pin',report.id === current.pinnedId ? copy.pinned : copy.pin);
      pin.setAttribute('aria-pressed',String(report.id === current.pinnedId));
      pin.onclick = () => window.aitQuota.action('pin',report.id === current.pinnedId ? '' : report.id);
      header.append(identity,pin);
      section.append(header);
    }
    const reportStale = stale || (report.observedAt != null && Date.now() - report.observedAt >= 300000);
    if (reportStale || report.status !== 'available') {
      section.append(element('div','empty',reportStale ? copy.staleDetail : copy[report.failure ?? report.status] ?? copy.unavailable));
    } else {
      report.windows.forEach(window => {
        const expired = window.resetsAt && Date.parse(window.resetsAt) <= Date.now();
        const raw = window.remainingPct ?? (window.usedPct == null ? null : 100 - window.usedPct);
        const remaining = expired || raw == null ? null : Math.max(0,Math.min(100,raw));
        const meter = element('div','meter');
        const title = element('div','row');
        title.append(element('span','',window.label),element('span','remaining',remaining == null ? copy.remainingUnknown : message('remaining', {amount: percent.format(remaining / 100)})));
        meter.append(title);
        if (remaining != null) {
          const track = element('div','track');
          track.setAttribute('role','meter');
          track.setAttribute('aria-label',message('sourceRemaining', {source: window.label}));
          track.setAttribute('aria-valuenow',String(remaining));
          track.setAttribute('aria-valuemin','0');
          track.setAttribute('aria-valuemax','100');
          const fill = element('div',remaining < 20 ? 'fill low' : 'fill');
          fill.style.width = remaining + '%';
          track.append(fill);
          meter.append(track);
        }
        const foot = element('div','row muted');
        foot.append(element('span','',remaining == null ? '' : message('used', {amount: percent.format((100 - remaining) / 100)})), element('span','',resetLabel(window.resetsAt)));
        meter.append(foot);
        section.append(meter);
      });
      report.balances.forEach(balance => {
        let text = copy.balanceUnknown;
        if (balance.remaining != null) {
          text = balance.unit === 'usd' || balance.unit === 'cny'
            ? new Intl.NumberFormat(locale, {style:'currency', currency:balance.unit.toUpperCase(), currencyDisplay:'code'}).format(balance.remaining)
            : message('balanceAmount', {amount:numbers.format(balance.remaining), unit:copy[balance.unit]});
        }
        const row = element('div','row meter');
        row.append(element('span','',balance.label),element('span','remaining',text));
        section.append(row);
      });
      if (!report.windows.length && !report.balances.length) section.append(element('div','empty',copy.noQuota));
    }
    if (report.fetchedAt && Number.isFinite(Date.parse(report.fetchedAt))) section.append(element('div','source muted',message('sourceUpdated', {time:new Date(report.fetchedAt).toLocaleString(locale)})));
    return section;
  }
}
async function update() {
  try { current = await window.aitQuota.snapshot(); paint(); }
  catch { document.getElementById('updated').textContent = copy.loadFailed; }
}
document.querySelectorAll('[data-action]').forEach(button => button.onclick = () => window.aitQuota.action(button.dataset.action));
window.aitQuota.onChange(update);
setInterval(paint,30000);
void update();
`;

export function usagePopoverHtml(locale: string): string {
  const initial = JSON.stringify({ locale, copy: quotaCopy(locale) }).replaceAll("<", "\\u003c");
  const localizedScript = `const initial = ${initial};\n${script}`;
  const scriptHash = createHash("sha256").update(localizedScript).digest("base64");
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${scriptHash}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>Ait</title><style>
:root { color-scheme:light dark; --fg:light-dark(#252628,#eff0f2); --muted:light-dark(#72767d,#a4a7af); --bg:light-dark(#fafafa,#26272b); --soft:light-dark(#eeeff1,#34353b); --line:light-dark(#e4e5e7,#3b3d43); --green:light-dark(#368463,#76c9a3); --warn:light-dark(#b36721,#e9b47d); }
* { box-sizing:border-box; }
body { margin:0; background:var(--bg); color:var(--fg); font:12px -apple-system,BlinkMacSystemFont,sans-serif; }
button { font:inherit; color:inherit; }
button { background:transparent; border:0; padding:6px; border-radius:5px; }
button:hover { background:var(--soft); }
button:focus-visible { outline:2px solid var(--green); outline-offset:-2px; }
header { padding:19px 20px 15px; position:sticky; top:0; background:var(--bg); z-index:1; }
.row { display:flex; align-items:center; justify-content:space-between; gap:10px; }
.brand { font-size:14px; font-weight:600; }
.heading { display:flex; align-items:baseline; gap:9px; }
.muted,.plan,.source { color:var(--muted); font-size:11px; }
.name { font-size:13px; font-weight:500; }
.filter { margin-top:14px; }
#devices { max-width:55%; background:var(--soft); color:var(--fg); font:inherit; border:0; border-radius:6px; padding:6px; }
.device-group { border-top:1px solid var(--line); }
.device-name { margin:0; padding:8px 20px; background:var(--soft); color:var(--fg); font-size:12px; font-weight:600; overflow-wrap:anywhere; }
.report { padding:12px 20px 14px; }
.report + .report { border-top:1px solid var(--line); }
.identity { display:flex; align-items:baseline; flex-wrap:wrap; gap:3px 8px; min-width:0; overflow-wrap:anywhere; }
.provider-name { margin:0; font-size:13px; font-weight:600; }
.pin { font-size:11px; color:var(--muted); }
.pin[aria-pressed=true] { color:var(--fg); background:var(--soft); }
.meter { margin-top:13px; font-size:11px; }
.remaining { font-size:12px; font-variant-numeric:tabular-nums; }
.track { height:5px; border-radius:4px; background:var(--soft); overflow:hidden; margin:7px 0; }
.fill { height:100%; background:var(--green); }
.fill.low { background:var(--warn); }
.source { margin-top:12px; }
.empty { padding:16px 20px; color:var(--muted); line-height:1.6; }
.report .empty { padding:16px 0 0; }
footer { border-top:1px solid var(--line); padding:10px 15px; position:sticky; bottom:0; background:var(--bg); }
</style></head><body><div id="content"><header><div class="row"><span class="brand">AIT</span><span class="muted" id="online"></span></div><div class="row filter"><label for="devices" class="name" id="title"></label><select id="devices"></select></div></header><main id="reports"></main><footer><div class="row"><span class="muted" id="updated"></span><button data-action="refresh"></button></div></footer></div><script>${localizedScript}</script></body></html>`;
}
