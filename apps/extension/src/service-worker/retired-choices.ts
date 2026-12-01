/**
 * 044 R-592, FR-634, FR-642: the owner's stored agent choices - the default agent and the per-agent
 * switches (`agentChoices`) and the older composer's last agent (`conversationLastAgent`) - have no
 * use now that the side panel runs Usher alone. Both keys are removed from `chrome.storage.local` every
 * time the worker starts; removing a key that is not there changes nothing, so no marker is needed.
 */
export const RETIRED_CHOICE_KEYS = ["agentChoices", "conversationLastAgent"] as const;

/** The part of `chrome.storage.local` this uses; `remove` may be missing in a test stub. */
type RemovableStorage = { remove?(keys: string[]): Promise<void> };

export async function removeRetiredAgentChoices(
  storage: () => RemovableStorage | undefined = () => globalThis.chrome?.storage?.local as RemovableStorage | undefined,
): Promise<void> {
  await storage()?.remove?.([...RETIRED_CHOICE_KEYS]);
}
