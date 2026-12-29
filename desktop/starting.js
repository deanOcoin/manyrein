const [words, bar] = [document.querySelector("p"), document.querySelector("progress")];
desktop.onProgress((text, share) => {
  if (text) words.textContent = text;
  bar.classList.toggle("on", share !== undefined);
  if (share !== undefined) bar.value = share;
});
desktop.ready();
