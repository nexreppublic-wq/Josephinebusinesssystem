// v2.3.3 (Owner 2026-11-10): WhatsApp shows Markdown literally ("**粗体**" arrives with its asterisks). Every AI reply
// is turned into WhatsApp text formatting before it is stored for sending. Only markup characters change: letters,
// digits, amounts and currencies stay exactly as the model wrote them, so the price check sees the same numbers.

// Markdown to WhatsApp text: double-asterisk or double-underscore bold becomes single-asterisk bold, ~~x~~ becomes ~x~,
// heading marks and backticks are removed, [text](url) becomes "text url", a "* item" line becomes "• item", and
// code-fence lines are removed. Text that would become empty is kept as it was.
export function whatsAppPlainText(text: string): string {
  const converted = text
    .replace(/\r\n?/gu, "\n")
    .replace(/^[ \t]*```[^\n]*(?:\n|$)/gmu, "")
    .replace(/!?\[([^\]\n]+)\]\(([^\s)]+)\)/gu, "$1 $2")
    .replace(/\*\*(?=\S)([^*\n]+?)\*\*/gu, "*$1*")
    .replace(/__(?=\S)([^_\n]+?)__/gu, "*$1*")
    .replace(/~~(?=\S)([^~\n]+?)~~/gu, "~$1~")
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gmu, "")
    .replace(/^([ \t]*)[*+][ \t]+/gmu, "$1• ")
    .replace(/`/gu, "")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
  return converted || text.trim();
}
