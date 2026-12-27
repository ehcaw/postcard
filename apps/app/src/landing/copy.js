/* The copy button beside the commands on the front page. Without this script, the button stays hidden. */
(() => {
  const button = document.querySelector(".command button");
  const code = document.querySelector(".command code");
  button.hidden = false;
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(code.textContent);
      button.textContent = "Copied";
      setTimeout(() => (button.textContent = "Copy"), 2000);
    } catch {
      // The browser refused. Select the commands, so that they are one key press from copied.
      getSelection().selectAllChildren(code);
    }
  });
})();
