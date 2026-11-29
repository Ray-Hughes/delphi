# Vesra 2.1 design

## Goals
A calmer, bigger, more purposeful app: more room for work, fewer boxes, one accent, keyboard first. Paper (beige) and dark themes are kept.

## What we borrowed
- Linear: warm, quiet surfaces and reduced iconography. Content sits on a floating canvas with soft radius and a hairline edge.
- Things 3: restraint. One accent colour, generous spacing, and a Home that greets you with what matters today.
- Superhuman: speed and keys. j/k move through lists, x ticks, e opens, c adds, / searches, and the Ctrl+K palette shows each command's shortcut so it teaches as you use it.
- Raycast: the global bar. The top bar search opens the palette, which jumps to anything.
- Arc: a slim places rail plus a collapsible sidebar (Ctrl+B). At narrow widths the sidebar becomes an overlay instead of squeezing the canvas.
- VS Code agent sessions: Home groups agents by state (needs you, running) so the control centre reads at a glance.
- Obsidian and Heptabase: a memory graph. The new Footprint trails mode draws each footprint as a path where worn trails are thick, warm and solid, and unused ones are thin, dotted and overgrown with grass.

## Window controls
Native titleBarOverlay buttons cannot be covered by DOM, so they were removed. The window is frameless (titleBarStyle hidden) and the page draws minimize, maximize and close, wired through the win:control IPC. The top bar hides them while a drawer is open, and the drawer draws its own set inline. This lets drawers sit flush to the top edge, above where the buttons were, and works at every width. macOS keeps its native traffic lights. The old 40px drawer padding hack is gone.

## Layout
Top bar (brand, sidebar toggle, back and forward, breadcrumbs, search, live status, window controls), places rail, context sidebar, floating canvas, optional right inspector. Content has a max width on wide screens, and the UI is zoomed on 2.5K and 4K displays so it stays readable.

## Home
A command centre: greeting, KPI tiles with sparklines, focus tasks, agents, memory health donut, footprint wear bars, project progress and 14-day activity. It uses skeleton loaders and inline SVG empty states.

## Extensions
Cards stay uniform in size with a See more button, as in 1.11.2.

## Accessibility
prefers-reduced-motion disables view transitions and animation. Focus rings are visible on task rows and controls. No horizontal scrolling from 640px to 4K.
