import type { ReactElement } from "react";
import type { SettingsRoute } from "../routes.js";
import { RememberedMoves, SiteRows } from "./SiteRows.js";
import { UploadFolders } from "./UploadFolders.js";

/**
 * 024 FR-385: Sites & permissions - sites (with what was allowed for good), then upload folders.
 * 047 R-617: the paired outside agents moved to the Outside agents tab.
 */
export function SitesSection(props: { route: SettingsRoute }): ReactElement {
  return (
    <div className="stack narrow" data-section-body="sites">
      <SiteRows route={props.route} />
      <RememberedMoves />
      <UploadFolders />
    </div>
  );
}
