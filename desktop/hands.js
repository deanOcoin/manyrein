// The small panel that stays on top of everything while a model controls the mouse.
window.hands.onTitle((title, shortcut) => {
  document.getElementById("title").textContent = title;
  document.querySelector("button").textContent = `Stop ${shortcut}`;
});
document.querySelector("button").addEventListener("click", () => window.hands.stop());
