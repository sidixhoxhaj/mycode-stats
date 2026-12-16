# 0010. Draw charts with plain SVG and CSS

- **Status:** Accepted
- **Date:** 2026-12-14

## Context

The app needs a few chart types (stacked bars, heatmaps, calendar, bar lists) and should stay small.

## Decision

Write the charts by hand in `src/components/Charts.tsx`, following the dataviz rules: color by tool, one-hue sequential ramps per theme, hover tooltips, recessive axes.

## Alternatives

- **Recharts / Chart.js / ECharts**: Hundreds of KB, and heatmaps/calendars need extra work anyway.

## Consequences

Full control over look and dark mode, small bundle. New chart types cost some code.
