export function bindChatKeyboard(input, { submit, busy = () => false, mobile = () => false }) {
  let composing = false;
  input.addEventListener("compositionstart", () => { composing = true; });
  input.addEventListener("compositionend", () => { composing = false; });
  input.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing || composing || event.keyCode === 229 || mobile()) return;
    event.preventDefault();
    if (!event.repeat && !busy()) submit();
  });
}
