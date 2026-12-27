/* The copy buttons on the front page. Without this script, the buttons stay hidden. */
for (const box of document.querySelectorAll(".command")) {
  const button = box.querySelector("button");
  const code = box.querySelector("code");
  button.hidden = false;
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(code.textContent);
      button.textContent = "Copied";
      setTimeout(() => (button.textContent = "Copy"), 2000);
    } catch {
      // The browser refused. Select the text, so that it is one key press from copied.
      getSelection().selectAllChildren(code);
    }
  });
}
