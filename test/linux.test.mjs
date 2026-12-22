import test from "node:test";
import assert from "node:assert/strict";
import { linuxDesktop } from "../bridge/linux.mjs";

test("GNOME capture and input share a lazy session with logical bounds and physical crops", async () => {
  let opened = false;
  const driver = {
    gnome: true,
    portal: {},
    open() { opened = true; },
    close() { opened = false; },
    monitor: () => ({ x: -800, y: 0, width: 800, height: 600, positioned: true }),
    cursor: () => ({ x: -20, y: 45 }),
    screenshot() {
      assert.ok(opened);
      return { image: Buffer.from("frame"), width: 1600, height: 1200 };
    },
  };
  const capture = {
    region(rect, width, height) {
      assert.deepEqual([width, height], [1600, 1200]);
      return rect;
    },
  };
  const nativeImage = {
    createFromBitmap(image, size) {
      assert.equal(image.toString(), "frame");
      return { getSize: () => size, crop: () => ({ toPNG: () => Buffer.from("png") }) };
    },
  };
  const screen = linuxDesktop(driver, capture, nativeImage, async () => null);
  assert.equal(opened, false);
  assert.equal(screen.driver, driver);
  assert.deepEqual(await screen.bounds(), { x: -800, y: 0, width: 800, height: 600 });
  assert.deepEqual(await screen.cursor(), { x: -20, y: 45 });
  assert.equal(await screen.focus(), null);
  assert.equal(await screen.crop({}), "data:image/png;base64,cG5n");
  driver.portal.token.save("permission");
  assert.equal(driver.portal.token.load(), "permission");
  screen.close();
  assert.equal(driver.portal.token.load(), null);
  assert.equal(opened, false);
});

test("cancellation and portal denial never fall through to XWayland", async () => {
  const driver = { gnome: true, portal: {}, open() { throw Error("Denied"); } };
  const screen = linuxDesktop(driver);
  await assert.rejects(screen.snapshot(AbortSignal.abort()), { name: "AbortError" });
  await assert.rejects(screen.snapshot(), /Denied/);
  await assert.rejects(screen.cursor(), /Denied/);
});

test("X11 and Hyprland keep the headless driver's focus and exact crop", async () => {
  const backend = { focus: () => "123", crop: () => "png", frame: () => "jpeg" };
  const screen = linuxDesktop({}, { createScreen: () => backend }, {
    createFromDataURL: (data) => ({ data, isEmpty: () => false }),
  });
  assert.equal(screen.focus(), "123");
  assert.equal(screen.crop(), "png");
  assert.equal((await screen.snapshot()).data, "jpeg");
});

test("Linux requests launch through the shared driver without Windows APIs", async (t) => {
  const { existsSync } = await import("node:fs");
  if (process.platform !== "linux" || !existsSync(new URL("../vendor/opensky/app/linux.js", import.meta.url)))
    return t.skip("Needs Linux and npm run setup");
  const { createAgent } = await import("../bridge/agent.mjs");
  const launched = [];
  const screen = {
    driver: { launch: (name) => launched.push(name), typing: () => false },
    bounds: () => ({ x: 0, y: 0, width: 800, height: 600 }),
    cursor: () => ({ x: 100, y: 100 }),
  };
  const agent = createAgent({ screen, ai: { provider: "ollama" } });
  t.after(() => agent.close());
  const result = await agent.run("open calculator", { event() {} });
  assert.equal(result.ok, true, result.message);
  assert.deepEqual(launched, ["calculator"]);
});
