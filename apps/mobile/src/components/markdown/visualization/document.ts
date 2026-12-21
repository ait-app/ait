import type { Theme } from "@/styles/theme";

/** Codex writes a fragment that expects its host to supply the palette and base controls. */
export function visualizationDocument(fragment: string, theme: Theme) {
  const { colors, colorScheme } = theme;
  const { terminal } = colors;
  return `<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
:root {
  color-scheme: ${colorScheme};
  --font-size-base: 14px;
  --background: ${colors.background}; --foreground: ${colors.foreground};
  --card: ${colors.surface1}; --card-foreground: var(--foreground);
  --popover: ${colors.popover}; --popover-foreground: var(--foreground);
  --muted: ${colors.muted}; --muted-foreground: ${colors.foregroundMuted};
  --primary: ${colors.primary}; --primary-foreground: ${colors.primaryForeground};
  --secondary: ${colors.secondary}; --secondary-foreground: var(--foreground);
  --accent: ${colors.accent}; --accent-foreground: ${colors.accentForeground};
  --border: ${colors.border}; --input: ${colors.input}; --ring: ${colors.ring};
  --destructive: ${colors.destructive}; --blue: ${terminal.blue}; --green: ${colors.statusSuccess};
  --orange: ${colors.statusWarning}; --red: ${colors.statusDanger};
  --purple: ${colors.statusMerged}; --yellow: ${terminal.yellow};
  --viz-series-1: var(--blue); --viz-series-2: var(--purple); --viz-series-3: var(--green);
  --viz-series-4: var(--orange); --viz-series-5: var(--red); --viz-series-6: ${terminal.cyan};
  font: var(--font-size-base)/1.45 system-ui, sans-serif;
  background: var(--background); color: var(--foreground); accent-color: var(--accent);
}
* { box-sizing: border-box }
body { display: flow-root; margin: 0; padding: 4px }
h1, h2, h3, p { margin: 0 }
h3 { font-size: 1.1rem; font-weight: 500 }
.text-small { font-size: .86rem }
.text-muted { color: var(--muted-foreground) }
.tabular-nums { font-variant-numeric: tabular-nums }
.viz-row, .viz-controls, .form-check, .nav { display: flex; align-items: center; flex-wrap: wrap; gap: 8px }
.viz-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(180px,100%),1fr)); gap: 12px }
button, input, select, textarea { font: inherit; color: inherit }
.card, .btn, .nav-link, .form-control, .form-select {
  background: var(--card); border: 1px solid var(--border); border-radius: 8px; padding: 6px 12px;
}
.card { padding: 14px }
.btn, .nav-link, .form-check { cursor: pointer }
.btn:hover, .nav-link:hover { background: var(--muted) }
.btn-primary, .btn[aria-pressed=true], .nav-link[aria-selected=true] {
  color: var(--primary-foreground); background: var(--primary); border-color: var(--primary);
}
.form-switch input[type=checkbox] {
  appearance: none; margin: 0; padding: 3px; width: 34px; border-radius: 12px;
  background: var(--muted-foreground); cursor: inherit;
}
.form-switch input:checked { background: var(--accent) }
.form-switch input::before {
  content: ""; display: block; width: 14px; height: 14px; border-radius: 50%; background: var(--background);
}
.form-switch input:checked::before { transform: translateX(14px) }
@media (pointer: coarse) { .btn, .nav-link, .form-check { min-height: 44px } }
[hidden] { display: none !important }
</style>
<body>
<script>
// State is local to this preview. No messages, commands or files are exposed to the fragment.
window.openai = { widgetState: null, async setWidgetState(state) { this.widgetState = state } };
</script>
${fragment}`;
}
