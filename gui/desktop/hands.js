// The small panel that floats above everything while a model uses the mouse.
window.hands.onTitle((title, shortcut) => {
  document.getElementById("title").textContent = title;
  document.querySelector("button").textContent = `Stop ${shortcut}`;
});
document.querySelector("button").addEventListener("click", () => window.hands.stop());
