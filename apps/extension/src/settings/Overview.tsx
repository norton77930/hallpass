import type { ReactElement, Ref } from "react";
import { AttentionMark } from "../ui-shared/AttentionMark.js";
import { useSettings } from "./context.js";
import type { Overview as OverviewData, Tile } from "./overview-model.js";
import { Mark } from "./parts.js";
import type { SettingsRoute } from "./routes.js";

const TILE_LABEL: Record<Tile["id"], string> = {
  connection: "settings.tabs.connection",
  usher: "settings.tabs.usher",
  outside: "settings.tabs.outside",
  sites: "settings.tabs.sites",
  uploads: "settings.overview.tile.uploads",
  skills: "settings.overview.tile.skills",
};

/**
 * 047 FR-685, D-047-4, R-617: the settings home. One verdict, then a row per item that needs the owner -
 * its title, a one-line reason and the button that opens the tab holding the fix (the first row's is the
 * one primary button, FR-687) - then six tiles that each say an area's state in a word or a count and
 * open its tab. What it says is `overviewModel`'s; this only draws it.
 */
export function Overview(props: { model: OverviewData; headingRef: Ref<HTMLHeadingElement> }): ReactElement {
  const { t, navigate } = useSettings();
  const { model } = props;
  const count = model.items.length;
  const worst = model.items.some((item) => item.severity === "error") ? "error" : "warning";
  return (
    <div className="overview" data-section-body="overview">
      <section className="ov-hero" data-overview-verdict={model.verdict} aria-labelledby="sec-title">
        <div className="ov-hero-head">
          {model.verdict === "fine" ? (
            <span className="ov-verdict-mark ok" aria-hidden="true">
              ✓
            </span>
          ) : (
            <span className="ov-verdict-mark">
              <AttentionMark severity={worst} />
            </span>
          )}
          <div className="ov-hero-text">
            <h2 id="sec-title" ref={props.headingRef} tabIndex={-1}>
              {model.verdict === "fine"
                ? t("settings.overview.verdict.fine")
                : count === 1
                  ? t("settings.overview.verdict.one")
                  : t("settings.overview.verdict.many", { count })}
            </h2>
            <p className="meta">{t(model.verdict === "fine" ? "settings.overview.verdict.fineBody" : "settings.overview.verdict.attentionBody")}</p>
          </div>
        </div>
        {count === 0 ? null : (
          <ul className="ov-items">
            {model.items.map((item, index) => {
              const route: SettingsRoute = item.agent === undefined ? { section: item.tab } : { section: item.tab, agent: item.agent };
              return (
                <li key={item.id} className="ov-item" data-overview-item={item.id} data-severity={item.severity}>
                  <AttentionMark severity={item.severity} />
                  <span className="ov-item-text">
                    <strong>{t(item.titleKey, item.params)}</strong>
                    <span className="meta">{t(item.reasonKey, item.params)}</span>
                  </span>
                  <button type="button" className={index === 0 ? "btn primary" : "btn"} onClick={() => navigate(route)}>
                    {t(item.actionKey, item.params)}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <h3 className="ov-glance">{t("settings.overview.glance")}</h3>
      <ul className="ov-tiles">
        {model.tiles.map((tile) => (
          <li key={tile.id}>
            <button type="button" className="ov-tile" data-overview-tile={tile.id} data-state={tile.state} onClick={() => navigate({ section: tile.tab })}>
              <span className="ov-tile-head">
                <span className="ov-tile-label">{t(TILE_LABEL[tile.id])}</span>
                <TileMark tile={tile} />
              </span>
              <strong className="ov-tile-value">{tile.valueText}</strong>
              <span className="ov-tile-sub" {...(tile.subTitle === undefined ? {} : { title: tile.subTitle })}>
                {tile.subText}
              </span>
              <span className="ov-tile-more" aria-hidden="true">
                {t("settings.overview.manage")} ›
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** ok is the quiet check, attention the shared badge (D-047-5), info a neutral "i" in no warning colour. */
function TileMark(props: { tile: Tile }): ReactElement {
  if (props.tile.state === "attention") return <AttentionMark severity={props.tile.severity ?? "warning"} />;
  if (props.tile.state === "info") {
    return (
      <span className="mark info" aria-hidden="true">
        i
      </span>
    );
  }
  return <Mark kind="ok" />;
}
