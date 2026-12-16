import type { Tool } from "../../types";

/** Small color key for a chart series. */
export function Swatch({ color }: { color: string }) {
  return <i className="ui-swatch" style={{ background: color }} aria-hidden="true" />;
}

/** Round letter tile that names a tool: C for Claude Code, X for Codex. */
export function ToolTile({ tool }: { tool: Tool }) {
  const name = tool === "claude-code" ? "Claude Code" : "Codex";
  return (
    <span className={`ui-tile ui-tile--${tool}`} title={name} role="img" aria-label={name}>
      {tool === "claude-code" ? "C" : "X"}
    </span>
  );
}
