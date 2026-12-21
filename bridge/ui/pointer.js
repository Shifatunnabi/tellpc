// Switches the pointer's phase when the main process says so.
const pointer = document.querySelector(".tp-pointer");
window.tellpcPointer.onPhase((phase) => {
  pointer.dataset.phase = phase;
  pointer.setAttribute("aria-label", "TellPC pointer: " + phase);
});
