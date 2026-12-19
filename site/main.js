// Every outside link on the page, in one place. Leave one empty to keep its
// buttons pointing at the Download section (GitHub buttons hide instead).
const LINKS = {
  github: "https://github.com/Shifatunnabi/tellpc",
  download: "https://github.com/Shifatunnabi/tellpc/releases/latest",
  webapp: "/app/", // the phone app, served by the same relay as this page
};

for (const a of document.querySelectorAll("[data-link]")) {
  const url = LINKS[a.dataset.link];
  if (url) {
    a.href = url;
    if (a.dataset.link === "github") a.rel = "noopener";
  } else if (a.dataset.link === "github") a.hidden = true;
}
document.getElementById("year").textContent = new Date().getFullYear();

const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const gsap = window.gsap;

if (!gsap || reduced) {
  // No animation: show the finished scene.
  for (const el of document.querySelectorAll(".reveal, #m-you, .m-step, #m-ask, #m-done")) el.style.opacity = 1;
  for (const el of document.querySelectorAll(".reveal")) el.style.transform = "none";
} else {
  gsap.registerPlugin(window.ScrollTrigger);

  // Hero copy comes in first.
  gsap.from(".hero-in", { opacity: 0, y: 24, duration: 0.9, ease: "power3.out", stagger: 0.08 });
  gsap.from("#phone", { opacity: 0, y: 40, rotate: -3, duration: 1.1, ease: "power3.out", delay: 0.2 });
  gsap.from("#pc", { opacity: 0, x: 30, duration: 1.1, ease: "power3.out", delay: 0.35 });

  // Sections rise in as they scroll into view.
  for (const el of gsap.utils.toArray(".reveal")) {
    gsap.to(el, {
      opacity: 1,
      y: 0,
      duration: 0.8,
      ease: "power3.out",
      scrollTrigger: { trigger: el, start: "top 88%", once: true },
    });
  }

  heroScene();
}

// The looping story: type a request, send it, the PC works, the phone asks,
// you tap Allow, it's done.
function heroScene() {
  const request = "Find the March invoice and email it to Sam";
  const typed = document.getElementById("typed");
  const caret = document.getElementById("caret");
  const state = document.getElementById("ph-state");
  const rows = gsap.utils.toArray(".pc-row");
  const steps = gsap.utils.toArray(".m-step");
  const typing = { n: 0 };

  gsap.to(caret, { opacity: 0, repeat: -1, yoyo: true, duration: 0.5, ease: "steps(1)" });

  const tl = gsap.timeline({ repeat: -1, repeatDelay: 1.2, delay: 1.4 });
  tl.set(["#m-you", ...steps, "#m-ask", "#m-done", "#pc-banner", "#pc-pointer", "#packet"], { opacity: 0, y: 0 })
    .set(rows, { backgroundColor: "rgba(255,255,255,0)", color: "#a1a0b8" })
    .set(typing, { n: 0 })
    .call(() => {
      typed.textContent = "";
      state.textContent = "Online";
    })
    // 1. Type the request.
    .to(typing, {
      n: request.length,
      duration: 2.2,
      ease: "none",
      onUpdate: () => (typed.textContent = request.slice(0, Math.round(typing.n))),
    })
    // 2. Send it: the bubble pops up, a sealed packet crosses to the PC.
    .call(() => (typed.textContent = ""))
    .fromTo("#m-you", { opacity: 0, y: 12, scale: 0.96 }, { opacity: 1, y: 0, scale: 1, duration: 0.4, ease: "back.out(1.6)" })
    .call(() => (state.textContent = "Working…"))
    .fromTo("#packet", { opacity: 0, left: "0%" }, { opacity: 1, left: "100%", duration: 0.8, ease: "power2.inOut" }, "<")
    .to("#packet", { opacity: 0, duration: 0.2 })
    .to("#pc-banner", { opacity: 1, duration: 0.3 }, "<")
    // 3. The PC works, step by step, mirrored on the phone.
    .fromTo(steps[0], { opacity: 0, y: 6 }, { opacity: 1, y: 0, duration: 0.3 })
    .to("#pc-pointer", { opacity: 1, duration: 0.2 }, "<")
    .fromTo("#pc-pointer", { x: 140, y: 60 }, { x: 0, y: 0, duration: 0.6, ease: "power2.inOut" }, "<")
    .to(rows[0], { backgroundColor: "rgba(124,108,255,0.18)", color: "#fff", duration: 0.2 })
    .fromTo(steps[1], { opacity: 0, y: 6 }, { opacity: 1, y: 0, duration: 0.3 }, "<")
    .to("#pc-pointer", { y: 30, duration: 0.5, ease: "power2.inOut" }, "+=0.3")
    .to(rows[1], { backgroundColor: "rgba(124,108,255,0.18)", color: "#fff", duration: 0.2 })
    .fromTo(steps[2], { opacity: 0, y: 6 }, { opacity: 1, y: 0, duration: 0.3 }, "<")
    .to("#pc-pointer", { y: 60, duration: 0.5, ease: "power2.inOut" }, "+=0.3")
    .to(rows[2], { backgroundColor: "rgba(245,177,76,0.15)", color: "#fff", duration: 0.2 })
    // 4. It would send an email, so it asks.
    .fromTo("#m-ask", { opacity: 0, y: 16 }, { opacity: 1, y: 0, duration: 0.45, ease: "back.out(1.4)" })
    .call(() => (state.textContent = "Waiting for you"))
    .to("#allow", { scale: 1.06, duration: 0.25, yoyo: true, repeat: 3 }, "+=0.5")
    // 5. Tap Allow.
    .fromTo("#tap", { opacity: 0.8, scale: 0.4 }, { opacity: 0, scale: 2.2, duration: 0.55, ease: "power2.out" })
    .to("#m-ask", { opacity: 0.35, duration: 0.3 }, "+=0.15")
    .to(rows[2], { backgroundColor: "rgba(61,220,151,0.15)", duration: 0.3 }, "<")
    // 6. Done.
    .fromTo("#m-done", { opacity: 0, y: 12 }, { opacity: 1, y: 0, duration: 0.45, ease: "back.out(1.6)" }, "+=0.4")
    .call(() => (state.textContent = "Online"))
    .to(["#pc-banner", "#pc-pointer"], { opacity: 0, duration: 0.4 }, "<")
    .to({}, { duration: 2.6 })
    .to(["#m-you", ...steps, "#m-ask", "#m-done"], { opacity: 0, y: -8, duration: 0.4, stagger: 0.03 });
}
