import { Button, CopyAddress, Meter } from "../ui";
import type { Updates } from "../useUpdates";

/** Where .deb and .rpm users get a new version (the updater can't replace those installs). */
export const RELEASES_PAGE = "github.com/sidixhoxhaj/mycode-stats/releases/latest";

/** "A new version is available", then download progress. Shown above every page. */
export function UpdateBanner({ updates }: { updates: Updates }) {
  const { state, install, dismiss, banner } = updates;
  if (!banner) return null;

  if (state.kind === "installing") {
    const { info, step, percent } = state;
    return (
      <div className="banner update-banner" role="status">
        <span className="ui-row-text">
          <span>{step === "download" ? `Downloading MyCode Stats ${info.version}…` : `Installing MyCode Stats ${info.version}…`}</span>
          <span>{step === "download" ? "It's checked before it's installed." : "The app restarts when it's done."}</span>
        </span>
        {step === "download" && percent !== null && <Meter value={percent} label="Download" small />}
      </div>
    );
  }

  if (state.kind === "error" && state.info) {
    return (
      <div className="banner bad update-banner" role="alert">
        <span className="ui-row-text">
          <span>Couldn't update to {state.info.version}</span>
          <span>{state.message}</span>
        </span>
        <Button onClick={install}>Try Again</Button>
      </div>
    );
  }

  if (state.kind !== "available") return null;
  const { info } = state;
  return (
    <div className="banner update-banner">
      <span className="ui-row-text">
        <span>MyCode Stats {info.version} is available</span>
        <span>{info.manual ? "Download the .deb or .rpm from the releases page and install it over this one." : "Your settings and data stay as they are."}</span>
      </span>
      {info.manual && <CopyAddress address={RELEASES_PAGE} label="Releases page" />}
      <span className="update-actions">
        <Button onClick={dismiss}>Later</Button>
        {!info.manual && <Button variant="primary" onClick={install}>Update &amp; Restart</Button>}
      </span>
    </div>
  );
}
