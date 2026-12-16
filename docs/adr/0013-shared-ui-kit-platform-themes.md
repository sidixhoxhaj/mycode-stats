# 0013. One shared UI kit, skinned per platform with design tokens

- **Status:** Accepted
- **Date:** 2026-12-16

## Context

The app has a full design for macOS, Windows 11 and Linux (GNOME), plus a brand (logo, Prompt Blue).
The three platform designs share the same layout, content and behaviour. They differ only in
font, corner radius, depth, greys, control shape, title size and how the selected sidebar row looks.
The brand also recolours the charts: Claude Code dark blue, Codex light blue, which changes rule 10
in AGENTS.md (it was Claude Code orange, Codex blue).

## Decision

Keep one React component tree. Put every visual value in `src/ui/tokens.css`, in three layers:
brand, semantic (what a value is for), and platform (`html[data-platform]` remaps the semantic
layer). `src/ui/platform.ts` reads the OS from the webview's user agent. Components use only semantic
tokens and are organised as atoms → molecules → organisms → views. Only a few organisms (the sidebar's
selected row, tray menus) may branch on the platform.

Windows and title bars stay native on every platform. Light and dark follow the system; there is no
toggle. Charts use the brand ramp: Claude Code dark, Codex light, sequential ramps one hue.

## Alternatives

- **A component set per platform**: every screen written three times for differences that are CSS.
- **A UI library (Fluent, Adwaita, etc.)**: three dependencies, and still no shared look.
- **Custom title bars from the design**: lose native snapping, menus and accessibility.

## Consequences

A platform tweak is a token change. Mobile (iOS) is out of scope for now and gets no skin.
Screens must be checked on all three skins; in the browser preview add `?platform=windows` or
`?platform=linux`.
