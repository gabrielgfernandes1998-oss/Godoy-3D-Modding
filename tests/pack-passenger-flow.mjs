import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { makeYdd, makeYft } from "../modules/vehicles/tests/fixtures.js";

export async function exercisePackPassengerPeds(page) {
  await page.evaluate((bytes) => {
    const disk = new Map();
    window.packPedTest = { disk, loads: [] };
    let configured = false;
    window.godoyNative = {
      status: async () => ({ available: true, configured }),
      configure: async () => { configured = true; return { configured }; },
      loadPed: async (gender) => {
        assertGender(gender);
        window.packPedTest.loads.push(gender);
        return {
          ped: gender === "male" ? "mp_m_freemode_01" : "mp_f_freemode_01",
          assets: ["head_000_r.ydd", "uppr_015_r.ydd"].map((name) => ({ name, bytes: new Uint8Array(bytes) })),
          missing: [],
        };
      },
      readPedLibrary: async (gender, kind) => disk.get(gender + kind) ?? null,
      writePedLibrary: async (gender, kind, record) => disk.set(gender + kind, record),
      deletePedLibrary: async (gender, kind) => disk.delete(gender + kind),
    };
    function assertGender(gender) {
      if (gender !== "male" && gender !== "female") throw Error("Unexpected GTA PED");
    }
  }, Array.from(makeYdd()));

  const tab = (name) => page.locator(`[data-tab="${name}"]`).click();
  await tab("vehicles");
  const vehicle = page.frameLocator("#vehicles iframe");
  const loc = (id) => vehicle.locator("#" + id);
  const loadStatus = (text) => loc("ped-preview-status").filter({ hasText: text }).waitFor();
  const dropdown = loc("ped-preview-library");
  await loc("model-file").setInputFiles({
    name: "preview.yft", mimeType: "application/octet-stream", buffer: Buffer.from(makeYft()),
  });
  await loc("asset-type").filter({ hasText: "YFT NATIVO" }).waitFor();
  await loc("vehicle-setup-tab").click();
  assert.equal(await loc("seat-plan").inputValue(), "");
  assert.equal(await dropdown.isEnabled(), true, "the PED picker is available before a seat is selected");
  await dropdown.selectOption("female");
  await loadStatus("Carregue este PED");

  await tab("pack");
  await page.locator("#pack-wireframe").check();
  const savePed = async (gender, name) => {
    await page.locator("#gender").selectOption(gender);
    await page.locator("#pack-load-ped").click();
    await page.locator("#pack-ped-status").filter({ hasText: name }).waitFor();
  };
  await savePed("female", "mp_f_freemode_01");
  await tab("vehicles");
  await loadStatus("mp_f_freemode_01.glb · pose estática");
  await tab("pack");
  await savePed("male", "mp_m_freemode_01");

  const saved = await page.evaluate(() => {
    window.__godoyPedSessionV1.clear();
    return ["male", "female"].map((gender) => {
      const { bytes, name } = window.packPedTest.disk.get(gender + "preview");
      const header = new DataView(bytes.buffer, bytes.byteOffset);
      const json = new TextDecoder().decode(bytes.subarray(20, 20 + header.getUint32(12, true)));
      const { meshes } = JSON.parse(json);
      return { name, meshes: meshes.length, triangles: meshes.every(({ primitives }) =>
        primitives.every(({ mode }) => mode === undefined || mode === 4),
      ) };
    });
  });
  assert.deepEqual(saved, [
    { name: "mp_m_freemode_01.glb", meshes: 4, triangles: true },
    { name: "mp_f_freemode_01.glb", meshes: 4, triangles: true },
  ], "the Pack registers both YDD components for each gender");
  await tab("vehicles");
  await dropdown.selectOption("male");
  await loadStatus("mp_m_freemode_01.glb · pose estática");
  assert.deepEqual(await page.evaluate(() => window.packPedTest.loads), ["female", "male"]);
  await loc("seat-x").fill("1.2");
  await loc("seat-add").click();
  assert.equal(await dropdown.inputValue(), "male", "the choice made before placement follows the seat");
  const stage = loc("scene");
  const shot = async () => {
    await stage.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    return stage.screenshot({ style: ".viewport > :not(#scene), #toast { visibility: hidden !important; }" });
  };
  const visible = await shot();
  await loc("ped-preview-show").uncheck();
  assert.ok(!(await shot()).equals(visible), "the registered PED is drawn on the seat");
  await loc("ped-preview-show").check();

  const [projectFile] = await Promise.all([page.waitForEvent("download"), loc("save-project").click()]);
  const project = JSON.parse(await readFile(await projectFile.path(), "utf8"));
  assert.equal(project.vehicleSetup.seats[0].preview.ped, "male");

  // Before this fix the Pack persisted a skeleton entry without the matching preview.
  await page.evaluate(() => {
    window.packPedTest.disk.delete("femalepreview");
    window.__godoyPedSessionV1.delete("female");
  });
  await dropdown.selectOption("female");
  await loadStatus("mp_f_freemode_01 · pose estática");
  assert.deepEqual(await page.evaluate(() => window.packPedTest.loads), ["female", "male", "female"]);
  assert.equal(await page.evaluate(() => window.packPedTest.disk.get("femalepreview")?.name), "mp_f_freemode_01.glb");
  console.log("Pack PEDs shared with vehicle seats, model persistence, and GTA fallback PASS");
}
