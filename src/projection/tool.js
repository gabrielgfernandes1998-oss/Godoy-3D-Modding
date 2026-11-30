import { projectionAnchor } from "./frame.js";
import "./tool.css";

const defaults = { width: .55, height: .3, depth: .13, visibleOnly: true, materials: null };
const fields = {
  width: "width", height: "height", depth: "depth", rotation: "rotation",
  opacity: "opacity", "flip-x": "flipX", "flip-y": "flipY", visible: "visibleOnly",
};
const layerProperties = ["rotation", "opacity", "flipX", "flipY"];
const dimensionField = (id, label, min, max, step = "any") =>
  `<label>${label}<input id="projection-${id}" type="number" min="${min}" max="${max}" step="${step}"></label>`;
const checkField = (id, label) =>
  `<label class="projection-check"><input id="projection-${id}" type="checkbox"> ${label}</label>`;

export class ProjectionTool {
  constructor(baker, { getLayer, getDocument, edit, render, notify, show3D }) {
    Object.assign(this, { baker, getLayer, getDocument, edit, render, notify });
    this.results = new WeakMap();
    this.previewLayer = null;
    this.section = document.createElement("section");
    this.section.id = "projection-panel";
    this.section.className = "section projection-panel hidden";
    this.section.innerHTML = `
      <div class="section-title">APLICAÇÃO NA TEXTURA</div>
      <label id="projection-new-mode">Modo de aplicação<select id="projection-mode">
        <option value="uv">UV Direto</option>
        <option value="3d">Projeção 3D</option>
      </select></label>
      <p id="projection-help" class="help" hidden>Posicione no modelo 3D. Para reposicionar, selecione a camada e arraste com Mover.</p>
      <fieldset id="projection-properties" hidden>
        <legend>Projeção 3D</legend>
        <div class="projection-grid">
          ${dimensionField("width", "Largura", .005, 10)}
          ${dimensionField("height", "Altura", .005, 10)}
          ${dimensionField("depth", "Profundidade", .005, 10)}
          ${dimensionField("rotation", "Rotação (°)", 0, 360)}
        </div>
        <label>Opacidade <output id="projection-opacity-out"></output>
          <input id="projection-opacity" type="range" min="0" max="100" step="1">
        </label>
        ${checkField("flip-x", "Espelhar horizontalmente")}
        ${checkField("flip-y", "Espelhar verticalmente")}
        <button id="projection-reset" type="button" class="full">Redefinir transformação</button>
        ${checkField("visible", "Apenas superfícies visíveis ao projetor")}
        <details><summary>Materiais da textura ativa</summary>
          <p class="help">Desmarque os materiais que devem ficar fora da projeção.</p>
          <div id="projection-materials"></div>
        </details>
      </fieldset>
      <p id="projection-status" class="help projection-status" role="status" hidden></p>`;
    document.querySelector(".right .panel-head").after(this.section);
    this.mode = this.field("mode");
    this.mode.onchange = () => {
      if (this.wantsPlacement()) show3D?.();
      this.render();
    };
    this.field("reset").onclick = () => this.attempt(() => {
      const layer = this.getLayer();
      if (!layer?.projection || layer.locked) return;
      if (layer.rotation || layer.flipX || layer.flipY)
        this.edit(layer, { rotation: 0, flipX: false, flipY: false }, "projection-reset", true);
    });
    for (const [id, prop] of Object.entries(fields)) {
      const input = this.field(id);
      const apply = () => {
        if (input.type !== "checkbox" && (!input.value || !input.checkValidity())) return;
        this.attempt(() => this.update(prop, input.type === "checkbox" ? input.checked : input.valueAsNumber, input));
      };
      input.oninput = apply;
      input.onchange = () => this.finish();
      input.onblur = () => this.finish();
    }
  }

  field(id) {
    return this.section.querySelector("#projection-" + id);
  }

  attempt(operation) {
    try { return operation(); }
    catch (error) { this.notify(error.message); }
  }

  wantsPlacement() {
    return this.mode.value === "3d";
  }

  anchor(hit, previous = null) {
    if (!hit?.point || !(hit.projectionFace || hit.face) || !hit.camera)
      throw Error("Posicione a projeção diretamente no modelo 3D.");
    this.baker.syncModel();
    const reference = this.baker.model?.children[0];
    if (!reference || !this.baker.materials().length)
      throw Error("Vincule a textura ativa ao material para projetar.");
    this.baker.checkUVs();
    return projectionAnchor(reference, { ...hit, face: hit.projectionFace || hit.face }, hit.camera, previous);
  }

  place(layer, anchor) {
    const source = this.getDocument().projectionSource(layer);
    if (!source) throw Error("Carregue uma imagem ou digite o texto da projeção.");
    layer.width ??= source.width;
    layer.height ??= source.height;
    layer.projection = {
      ...defaults,
      height: Math.min(2, Math.max(.025, defaults.width * source.height / source.width)),
      ...anchor,
    };
    this.previewLayer = layer;
  }

  move(layer, hit) {
    if (!hit?.point) return;
    layer.projection = { ...layer.projection, ...this.anchor(hit, layer.projection) };
  }

  queue(callback) {
    this.pending = callback;
    this.frame ??= requestAnimationFrame(() => this.consume());
  }

  consume() {
    if (this.frame != null) cancelAnimationFrame(this.frame);
    this.frame = null;
    const callback = this.pending;
    this.pending = null;
    callback?.();
  }

  start(layer) {
    this.previewLayer = layer;
  }

  finish() {
    if (!this.previewLayer) return true;
    this.consume();
    const layer = this.previewLayer;
    this.previewLayer = null;
    this.propertyInput = null;
    try {
      this.render();
      return true;
    } catch (error) {
      this.previewLayer = layer;
      this.notify(error.message);
      return false;
    }
  }

  cancel() {
    if (this.frame != null) cancelAnimationFrame(this.frame);
    this.frame = this.pending = this.previewLayer = this.propertyInput = null;
  }

  update(prop, value, input) {
    const layer = this.getLayer();
    if (!layer?.projection || layer.locked) return;
    const direct = layerProperties.includes(prop);
    const previous = direct ? layer[prop] : layer.projection[prop];
    if (Object.is(previous, value)) return;
    const record = this.propertyInput !== input;
    this.propertyInput = input;
    this.previewLayer = layer;
    const patch = direct ? { [prop]: value } : { projection: { ...layer.projection, [prop]: value } };
    this.edit(layer, patch, input.id, record);
  }

  image(layer, doc) {
    const result = this.baker.bake(
      layer, doc.projectionSource(layer), doc.width, doc.height, this.previewLayer === layer,
    );
    this.results.set(layer, result);
    return result?.canvas;
  }

  sync(creating, layer, placing) {
    const projection = layer?.projection;
    this.section.classList.toggle("hidden", !creating && !projection);
    this.field("new-mode").hidden = !creating || placing;
    this.field("help").hidden = !projection && !this.wantsPlacement();
    const properties = this.field("properties"), status = this.field("status");
    properties.hidden = !projection;
    status.hidden = true;
    if (!projection) return;
    properties.disabled = !!layer.locked;
    this.field("reset").hidden = layer.type !== "image";
    for (const [id, prop] of Object.entries(fields)) {
      const input = this.field(id);
      const value = layerProperties.includes(prop) ? layer[prop] : projection[prop];
      if (input.type === "checkbox") input.checked = Boolean(value);
      else if (document.activeElement !== input) {
        input.value = prop === "rotation" ? (value >= 0 && value <= 360 ? value : ((value % 360) + 360) % 360) : value;
      }
    }
    this.field("opacity-out").value = layer.opacity + "%";
    this.syncMaterials(layer);
    const result = this.results.get(layer);
    if (result?.preview) return;
    const message = result?.sharedUV
      ? "UV compartilhado nesta área. A mesma pintura pode aparecer em outras superfícies."
      : !result?.painted ? "A projeção não atingiu a textura ativa. Confira a posição, a profundidade e os materiais." : "";
    status.textContent = message;
    status.hidden = !message;
  }

  syncMaterials(layer) {
    const container = this.field("materials"), materials = this.baker.materials();
    const signature = JSON.stringify(materials);
    if (this.materialSignature !== signature) {
      this.materialSignature = signature;
      container.replaceChildren(...materials.map(({ id, name }) => {
        const label = document.createElement("label"), checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.value = id;
        label.className = "projection-check";
        label.append(checkbox, name);
        checkbox.onchange = () => this.attempt(() => {
          const selected = [...container.querySelectorAll("input:checked")].map((el) => el.value);
          this.update("materials", selected.length === materials.length ? null : selected, checkbox);
          this.finish();
        });
        return label;
      }));
    }
    for (const checkbox of container.querySelectorAll("input"))
      checkbox.checked = !layer.projection.materials || layer.projection.materials.includes(checkbox.value);
  }
}
