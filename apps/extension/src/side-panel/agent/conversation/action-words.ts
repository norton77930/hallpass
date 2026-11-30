/**
 * What to call an action in a sentence that quotes it ("You rejected: {title}" - the line an older
 * log's permission answer left).
 *
 * Some agents sent a permission request with no title; substituting the blank would leave the sentence
 * ending in a dangling colon. So: the title when it says anything, else the first non-blank line of the
 * action's detail where the caller has it, else the panel's "an action it did not describe".
 */
export function actionWords(title: string | undefined, t: (key: string) => string, detail?: string): string {
  const named = (title ?? "").trim();
  if (named !== "") return title ?? "";
  const line = (detail ?? "")
    .split(/\r?\n/)
    .map((words) => words.trim())
    .find((words) => words !== "");
  return line ?? t("conversation.permission.unnamed");
}
