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

// The looping story: hold the mic and say a request, it's sent, the PC
// works, the phone asks, you tap Allow, it's done. On phones only one device
// shows at a time: the phone, then the PC in its place, then the phone again.
function heroScene() {
  const mm = gsap.matchMedia();
  mm.add({ small: "(max-width: 639px)", big: "(min-width: 640px)" }, (ctx) => heroTimeline(ctx.conditions.small));
}

function heroTimeline(small) {
  const request = "Find the March invoice and email it to Sam";
  const words = request.split(" ");
  const heard = document.getElementById("heard");
  const state = document.getElementById("ph-state");
  const bars = gsap.utils.toArray("#wave span");
  const rows = gsap.utils.toArray(".pc-row");
  const steps = gsap.utils.toArray(".m-step");
  const voice = { on: false, n: 0 };

  // The voice meter: flat dots when quiet, taller bars while speaking.
  const meter = () => {
    const t = performance.now() / 1000;
    bars.forEach((b, i) => {
      const age = (bars.length - 1 - i) * 0.07;
      const level = voice.on ? Math.abs(Math.sin((t - age) * 9.7) * Math.sin((t - age) * 3.3 + 1)) : 0;
      b.style.height = Math.max(3, level * 26) + "px";
      b.style.opacity = 0.45 + 0.55 * (i / bars.length);
    });
  };
  gsap.ticker.add(meter);

  const swap = (from, to) =>
    gsap.timeline()
      .to(from, { opacity: 0, scale: 0.94, duration: 0.35, ease: "power2.in" })
      .fromTo(to, { opacity: 0, scale: 0.94 }, { opacity: 1, scale: 1, duration: 0.45, ease: "power3.out" });

  const tl = gsap.timeline({ repeat: -1, repeatDelay: 1.2, delay: 1.4 });
  tl.set(["#m-you", ...steps, "#m-ask", "#m-done", "#pc-banner", "#pc-pointer", "#packet", "#listen"], { opacity: 0, y: 0 })
    .set(rows, { backgroundColor: "rgba(255,255,255,0)", color: "#a1a0b8" })
    .set(voice, { on: false, n: 0 })
    .call(() => {
      heard.textContent = "";
      state.textContent = "Online";
    });
  if (small) tl.set("#phone", { opacity: 1, scale: 1 }).set("#pc", { opacity: 0 });

  // 1. Hold the mic and speak.
  tl.fromTo("#mic-tap", { opacity: 0.9, scale: 0.6 }, { opacity: 0.6, scale: 1, duration: 0.25 })
    .to("#mic", { scale: 1.1, duration: 0.25 }, "<")
    .fromTo("#listen", { opacity: 0, y: 10 }, { opacity: 1, y: 0, duration: 0.3, ease: "power2.out" }, "<")
    .call(() => {
      voice.on = true;
      heard.textContent = "Start speaking…";
    })
    .to(voice, {
      n: words.length,
      duration: 2.6,
      ease: "none",
      delay: 0.3,
      onUpdate: () => {
        const n = Math.round(voice.n);
        if (n) heard.textContent = words.slice(0, n).join(" ");
      },
    })
    // 2. Let go: it's sent.
    .call(() => (voice.on = false))
    .to("#mic-tap", { opacity: 0, duration: 0.2 }, "+=0.2")
    .to("#mic", { scale: 1, duration: 0.2 }, "<")
    .to("#listen", { opacity: 0, y: 6, duration: 0.25 }, "<")
    .fromTo("#m-you", { opacity: 0, y: 12, scale: 0.96 }, { opacity: 1, y: 0, scale: 1, duration: 0.4, ease: "back.out(1.6)" })
    .call(() => (state.textContent = "Working…"));
  if (small) tl.add(swap("#phone", "#pc"), "+=0.5");
  else tl.fromTo("#packet", { opacity: 0, left: "0%" }, { opacity: 1, left: "100%", duration: 0.8, ease: "power2.inOut" }, "<").to("#packet", { opacity: 0, duration: 0.2 });

  // 3. The PC works, step by step, mirrored on the phone.
  tl.to("#pc-banner", { opacity: 1, duration: 0.3 }, "<")
    .fromTo(steps[0], { opacity: 0, y: 6 }, { opacity: 1, y: 0, duration: 0.3 })
    .to("#pc-pointer", { opacity: 1, duration: 0.2 }, "<")
    .fromTo("#pc-pointer", { x: 140, y: 60 }, { x: 0, y: 0, duration: 0.6, ease: "power2.inOut" }, "<")
    .to(rows[0], { backgroundColor: "rgba(124,108,255,0.18)", color: "#fff", duration: 0.2 })
    .fromTo(steps[1], { opacity: 0, y: 6 }, { opacity: 1, y: 0, duration: 0.3 }, "<")
    .to("#pc-pointer", { y: 30, duration: 0.5, ease: "power2.inOut" }, "+=0.3")
    .to(rows[1], { backgroundColor: "rgba(124,108,255,0.18)", color: "#fff", duration: 0.2 })
    .fromTo(steps[2], { opacity: 0, y: 6 }, { opacity: 1, y: 0, duration: 0.3 }, "<")
    .to("#pc-pointer", { y: 60, duration: 0.5, ease: "power2.inOut" }, "+=0.3")
    .to(rows[2], { backgroundColor: "rgba(245,177,76,0.15)", color: "#fff", duration: 0.2 });
  if (small) tl.add(swap("#pc", "#phone"), "+=0.6");

  // 4. It would send an email, so it asks.
  tl.fromTo("#m-ask", { opacity: 0, y: 16 }, { opacity: 1, y: 0, duration: 0.45, ease: "back.out(1.4)" })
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

  return () => gsap.ticker.remove(meter);
}
