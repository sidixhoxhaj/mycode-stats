import type { Tool } from "../../types";
import claudeLogo from "../../assets/claude-code.svg";
import codexLogo from "../../assets/codex.svg";

/** Small color key for a chart series. */
export function Swatch({ color }: { color: string }) {
  return <i className="ui-swatch" style={{ background: color }} aria-hidden="true" />;
}

/** Round tile with the tool's logo, in white on the tool's colour. */
export function ToolTile({ tool }: { tool: Tool }) {
  const name = tool === "claude-code" ? "Claude Code" : "Codex";
  const logo = `url("${tool === "claude-code" ? claudeLogo : codexLogo}")`;
  return (
    <span className={`ui-tile ui-tile--${tool}`} title={name} role="img" aria-label={name}>
      <i aria-hidden="true" style={{ maskImage: logo, WebkitMaskImage: logo }} />
    </span>
  );
}
