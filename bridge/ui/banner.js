const text = document.getElementById("text");
window.tellpc.onText((value) => (text.textContent = value));
document.getElementById("stop").addEventListener("click", () => window.tellpc.stop());
