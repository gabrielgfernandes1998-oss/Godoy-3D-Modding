import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import { createServer } from "vite";
import { makeResource, makeYdd, makeYft } from "../modules/vehicles/tests/fixtures.js";
import { parseYtd } from "../modules/vehicles/src/formats/ytd.js";

const server = await createServer({ server: { host: "127.0.0.1", hmr: false, watch: null } });
await server.listen();
const origin = server.resolvedUrls.local[0];
let browser;

try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || (existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined),
    args: ["--no-sandbox", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("dialog", (dialog) => dialog.accept());
  await page.goto(origin);
  const { glb, art, blank, atlas, steep } = await makeFixtures(page);
  const png = (name, data) => upload(name, Buffer.from(data, "base64"));
  const loc = (id) => page.locator("#" + id);
  const download = async (id) => {
    const [file] = await Promise.all([page.waitForEvent("download"), loc(id).click()]);
    return readFile(await file.path());
  };

  assert.deepEqual(atlas, {
    left: [255, 0, 0, 255],
    right: [0, 0, 255, 128],
    far: [0, 0, 0, 0],
    padded: [255, 0, 0, 255],
    filtered: [0, 0, 0, 0],
    occlusionOff: true,
    shared: true,
  });
  assert.ok(steep.left > .98 && steep.right > .98,
    "the shallow viewing angle does not tear across steep UV islands " + JSON.stringify(steep));
  assert.ok(steep.manual < .2, "the manual projection depth clips the curve");
  assert.equal(steep.rear, 0, "automatic depth still protects a hidden surface");
  for (const editor of ["vehicles", "clothing"]) {
    const vehicle = editor === "vehicles";
    const url = new URL("modules/" + editor + "/index.html", origin).href;
    const view = vehicle ? "back" : "front";
    const extension = vehicle ? "paintfive" : "godoycloth";
    const textTool = page.locator("[data-tool=text]");
    const textureRestored = page.getByText(vehicle ? "Textura importada" : "Textura aberta como base", { exact: false });
    const openModel = async () => {
      await loc("model-file").setInputFiles(upload("seams.glb", glb));
      await loc("asset-type").filter({ hasText: "IMPORTADO" }).waitFor();
    };

    await page.goto(url);
    await openModel();
    await loc("texture-file").setInputFiles(png("base.png", blank));
    await textureRestored.last().waitFor();
    await loc("image-file").setInputFiles(png("art.png", art));
    assert.equal(await loc("projection-mode").inputValue(), "3d");
    await loc("tab-uv").click();
    assert.equal(await loc("projection-mode").inputValue(), "uv");
    await loc("uv-view").click();
    if (vehicle) await loc("apply-decal").click();
    const direct = await download("export");
    await loc("projection-convert").click();
    await loc("camera-view").selectOption(view);
    await loc("scene").click();
    assert.ok(await loc("projection-auto-depth").isChecked());
    const surface = await download("export");
    assert.ok(!surface.equals(direct), editor + " converts the current layer to a surface projection");
    await loc("undo").click();
    assert.ok((await download("export")).equals(direct), editor + " undo conversion");
    await loc("redo").click();
    assert.ok((await download("export")).equals(surface), editor + " redo conversion");
    await loc("projection-width").fill("1.1");
    await loc("projection-auto-depth").uncheck();
    await loc("projection-depth").fill(".5");
    await loc("projection-depth").blur();

    const projected = await download("export");
    const samples = [[.39, .5], [.75, .64], [.25, .07]];
    const basePixels = [[255, 0, 0, 255], [0, 0, 255, 128], [0, 0, 0, 0]];
    assert.deepEqual(await readPixels(page, projected, samples), basePixels, editor + " UV seam and alpha");
    const saved = await download("save-project");
    await loc("model-file").setInputFiles(upload("seams." + extension, saved));
    await page.getByText("Projeto restaurado.").waitFor();
    assert.ok((await download("export")).equals(projected), editor + " project reload");
    await loc("projection-flip-x").check();
    const flipped = await download("export");
    assert.deepEqual(await readPixels(page, flipped, samples), [basePixels[1], basePixels[0], basePixels[2]]);
    await loc("undo").click();
    assert.ok((await download("export")).equals(projected), editor + " undo");
    await loc("redo").click();
    assert.ok((await download("export")).equals(flipped), editor + " redo");
    await loc("projection-reset").click();
    assert.ok((await download("export")).equals(projected), editor + " reset orientation");

    await page.locator(vehicle ? "[data-tool=select]" : "[data-tool=move]").click();
    await loc("camera-view").selectOption(view);
    const bounds = await loc("scene").boundingBox();
    await page.mouse.move(bounds.x + bounds.width * .5, bounds.y + bounds.height * .5);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width * .55, bounds.y + bounds.height * .49, { steps: 5 });
    await page.mouse.up();
    assert.ok(!(await download("export")).equals(projected), editor + " drag on the surface");
    await loc("undo").click();
    assert.ok((await download("export")).equals(projected), editor + " undo a surface move");

    await textTool.click();
    await loc("tab-uv").click();
    await loc("text-content").fill("marinha");
    await loc("uv-view").click();
    if (vehicle) await loc("apply-decal").click();
    await loc("projection-convert").click();
    await loc("camera-view").selectOption(view);
    await loc("scene").click();
    assert.equal(await loc("text-content").inputValue(), "marinha", editor + " converted text stays editable");
    await loc("projection-width").fill(".9");
    await loc("projection-width").blur();
    const withText = await download("export");
    const islandPoints = (left, top, right, bottom) =>
      Array.from({ length: 20 * 20 }, (_, i) => [
        left + (right - left) * (i % 20) / 20,
        top + (bottom - top) * Math.floor(i / 20) / 20,
      ]);
    for (const points of [islandPoints(.30, .25, .45, .75), islandPoints(.58, .50, .92, .82)]) {
      const withoutText = await readPixels(page, projected, points);
      const withIslandText = await readPixels(page, withText, points);
      assert.ok(withIslandText.some((rgba, i) => rgba.some((byte, channel) => byte !== withoutText[i][channel])),
        editor + " text reaches both sides of the seam");
    }
    assert.deepEqual(await readPixels(page, withText, [samples[2]]), [basePixels[2]], editor + " rear is untouched");

    await loc("camera-view").selectOption(view);
    const before = await captureStage(page, loc("scene"));
    await page.goto(url);
    await openModel();
    await loc("texture-file").setInputFiles(upload("baked.png", withText));
    await textureRestored.last().waitFor();
    await loc("camera-view").selectOption(view);
    const after = await captureStage(page, loc("scene"));
    assert.ok(before.equals(after), editor + " exported texture matches the 3D preview");

    await page.goto(url);
    await loc("model-file").setInputFiles(upload(vehicle ? "fixture.yft" : "fixture.ydd", vehicle ? makeYft() : makeYdd()));
    await loc("asset-type").filter({ hasText: "NATIVO" }).waitFor();
    await loc("ytd-file").setInputFiles(upload("fixture.ytd", blankYtd()));
    await loc("texture-name").filter({ hasText: "cloth_diffuse" }).waitFor();
    await loc("image-file").setInputFiles(png("art.png", art));
    await loc("projection-mode").selectOption("3d");
    await loc("camera-view").selectOption(view);
    await loc("scene").click();
    await loc("projection-width").fill("1.1");
    await loc("projection-width").blur();
    if (vehicle) await loc("apply-decal").click();
    const nativePng = await download("export");
    const expected = await readPixels(page, nativePng);
    const ytd = parseYtd(await download("export-native"));
    assert.ok(expected.some((value, i) => i % 4 === 3 && value === 128), editor + " projected ink in native export");
    assert.deepEqual(Array.from(ytd.textures[0].decode()), expected, editor + " PNG and uncompressed YTD parity");
    console.log(editor + " projection, rotated UVs, 3D reapplication and native export passed.");
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server.close();
}

function upload(name, bytes) {
  return { name, mimeType: "application/octet-stream", buffer: Buffer.from(bytes) };
}

function blankYtd() {
  return makeResource(13, ({ u8, u16, u32, ptr, text }) => {
    ptr(0x20, 0x100);
    u16(0x28, 1);
    u16(0x2a, 1);
    ptr(0x30, 0x180);
    u16(0x38, 1);
    u16(0x3a, 1);
    ptr(0x180, 0x200);
    ptr(0x228, 0x800);
    text(0x800, "cloth_diffuse");
    u16(0x250, 32);
    u16(0x252, 32);
    u16(0x254, 1);
    u16(0x256, 128);
    u32(0x258, 21);
    u8(0x25d, 1);
    ptr(0x270, 0, true);
  });
}

async function readPixels(page, png, points) {
  return page.evaluate(async ({ data, points }) => {
    const image = await createImageBitmap(await fetch("data:image/png;base64," + data).then((r) => r.blob()));
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0);
    if (!points) return Array.from(ctx.getImageData(0, 0, canvas.width, canvas.height).data);
    return points.map(([x, y]) => Array.from(
      ctx.getImageData(Math.floor(x * canvas.width), Math.floor(y * canvas.height), 1, 1).data,
    ));
  }, { data: png.toString("base64"), points });
}

async function captureStage(page, scene) {
  const box = await scene.boundingBox();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  return page.screenshot({
    clip: {
      x: Math.ceil(box.x + box.width * .15), y: Math.ceil(box.y + box.height * .25),
      width: Math.floor(box.width * .7), height: Math.floor(box.height * .5),
    },
    style: ".viewport > :not(#scene), #toast { visibility: hidden !important; }",
  });
}

async function makeFixtures(page) {
  return page.evaluate(async () => {
    const T = await import("/node_modules/three/build/three.module.js");
    const { GLTFExporter } = await import("/node_modules/three/examples/jsm/exporters/GLTFExporter.js");
    const { UVProjectionBaker } = await import("/src/projection/uv-baker.js");
    const model = new T.Group(), subject = new T.Group();
    model.add(subject);
    function plate(x0, x1, z, uv, name) {
      const geometry = new T.BufferGeometry();
      geometry.setAttribute("position", new T.Float32BufferAttribute([x0, -.5, z, x1, -.5, z, x1, .5, z, x0, .5, z], 3));
      geometry.setAttribute("uv", new T.Float32BufferAttribute(uv, 2));
      geometry.setIndex([0, 1, 2, 0, 2, 3]);
      geometry.computeVertexNormals();
      const mesh = new T.Mesh(geometry, new T.MeshStandardMaterial({ name }));
      mesh.userData.shaderIndex = subject.children.length;
      subject.add(mesh);
      return mesh;
    }
    const left = [.08, .20, .42, .20, .42, .80, .08, .80];
    plate(-1, 0, 0, left, "Esquerda");
    plate(0, 1, 0, [.58, .80, .58, .20, .92, .20, .92, .80], "Direita");
    const rear = plate(-1, 1, -.2, [.10, .02, .40, .02, .40, .12, .10, .12], "Traseira");
    const glb = Array.from(new Uint8Array(await new GLTFExporter().parseAsync(model, { binary: true })));

    const source = document.createElement("canvas");
    source.width = source.height = 192;
    const blank = source.toDataURL().split(",")[1];
    source.width = 32;
    source.height = 16;
    const ctx = source.getContext("2d");
    ctx.fillStyle = "#ff0000";
    ctx.fillRect(0, 0, 16, 16);
    ctx.fillStyle = "rgba(0,0,255,.5)";
    ctx.fillRect(16, 0, 16, 16);

    const renderer = new T.WebGLRenderer();
    const baker = new UVProjectionBaker(renderer, () => model, () => true);
    const projection = {
      center: [0, 0, 0], normal: [0, 0, 1], up: [0, 1, 0], facing: 1,
      depth: .4, width: 2, height: 1, visibleOnly: true, materials: null,
    };
    const bake = (engine = baker) => engine.bake({ projection }, source, 128, 128, false);
    const sample = (result, x, y) => Array.from(result.canvas.getContext("2d").getImageData(
      Math.floor(x * 128), Math.floor((1 - y) * 128), 1, 1,
    ).data);
    const result = bake();
    const atlas = {
      left: sample(result, .22, .5), right: sample(result, .75, .5), far: sample(result, .25, .07),
      padded: sample(result, .072, .5),
    };
    projection.visibleOnly = false;
    atlas.occlusionOff = sample(bake(), .25, .07)[3] > 0;
    projection.visibleOnly = true;
    projection.materials = ["native:1"];
    atlas.filtered = sample(bake(), .22, .5);
    projection.materials = null;
    rear.geometry.setAttribute("uv", new T.Float32BufferAttribute(left, 2));
    atlas.shared = bake(new UVProjectionBaker(renderer, () => model, () => true)).sharedUV;

    subject.clear();
    const strip = (x0, x1, z0, z1, coordinates) => {
      const { geometry } = plate(x0, x1, z0, coordinates, "Fuselage");
      const vertices = geometry.getAttribute("position");
      vertices.setZ(1, z1);
      vertices.setZ(2, z1);
    };
    strip(-.09, -.025, -.8, .5, left);
    strip(-.025, .025, .5, .5, [.47, .20, .54, .20, .54, .80, .47, .80]);
    strip(.025, .09, .5, -.8, [.58, .80, .58, .20, .92, .20, .92, .80]);
    strip(-.09, .09, -.86, -.86, [.10, .02, .40, .02, .40, .12, .10, .12]);
    const curved = new UVProjectionBaker(renderer, () => model, () => true);
    Object.assign(projection, { center: [0, 0, .5], width: 1.1, height: .8, depth: .13, autoDepth: true });
    const auto = bake(curved);
    const coverage = (result, x0, y0, x1, y1) => {
      let ink = 0;
      for (let y = 0; y < 16; y++) for (let x = 0; x < 24; x++) {
        if (sample(result, x0 + (x1 - x0) * x / 24, y0 + (y1 - y0) * y / 16)[3]) ink++;
      }
      return ink / (16 * 24);
    };
    projection.autoDepth = false;
    const steep = {
      left: coverage(auto, .11, .30, .38, .70),
      right: coverage(auto, .62, .30, .88, .70),
      rear: coverage(auto, .13, .04, .37, .10),
      manual: coverage(bake(curved), .11, .30, .38, .70),
    };
    renderer.dispose();
    return { glb, blank, art: source.toDataURL().split(",")[1], atlas, steep };
  });
}
