import type { ConversationAgentAvailability } from "@hallpass/contracts";

type T = (key: string) => string;

/** Install phases that mean a download is under way (R-375): the broker's file, or the live overview. */
const DOWNLOADING = new Set(["preparing", "downloading", "finishing"]);

/**
 * 024 FR-384, D-024-3: the one line that says why an enabled agent cannot start a conversation - or
 * nothing when it can. The agent's state comes from the worker's local check (D-024-19); getting it
 * ready - downloading, installing, a version that fits - happens on the settings page, never here, so
 * every line is followed by a link to that agent's card and none offers a download.
 *
 * An agent the worker has not reported yet gets the general line, and so does one the broker is still
 * checking (042 `checking`: a check that ran out of time, asked again in the background).
 */
export function notReadyReason(
  entry: ConversationAgentAvailability | undefined,
  agentName: string,
  t: T,
): string | undefined {
  const say = (sentence: string): string => sentence.replace(/\{agent\}/g, () => agentName);
  if (entry === undefined || entry.availability === "checking") return say(t("conversation.agentMenu.notReady"));
  switch (entry.availability) {
    case "ready":
      return undefined;
    case "needs-install":
      return entry.installing !== undefined || DOWNLOADING.has(entry.install?.phase ?? "")
        ? say(t("conversation.agentMenu.notReady.downloading"))
        : say(t("conversation.agentMenu.notReady.download"));
    case "missing":
      return say(t("conversation.agentMenu.notReady.missing"));
    case "needs-sign-in":
      // 042 R-559, FR-593: installed, not signed in. What to do is the entry's `signIn.nextStep`, said by the card.
      return say(t("conversation.agentMenu.notReady.signIn"));
    case "version-problem":
      return say(t("conversation.agentMenu.notReady.version"));
  }
}
