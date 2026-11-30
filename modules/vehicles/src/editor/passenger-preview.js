import { AnimationMixer, Box3, Group, LoadingManager, Vector3, MathUtils } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { readPed } from "../../../../src/ped-library.js";
import { buildNativeMeshPreview } from "../../../../src/native-mesh-preview.js";
import { parseYdd } from "../formats/ydd.js";

function settings(seat) {
  const stored = seat?.preview;
  const vector = (value, limit) => [0, 1, 2].map((i) =>
    Number.isFinite(value?.[i]) ? MathUtils.clamp(value[i], -limit, limit) : 0,
  );
  return {
    ped: ["male", "female"].includes(stored?.ped) ? stored.ped : "",
    offset: vector(stored?.offset, 10),
    angles: vector(stored?.angles, 360),
    clip: typeof stored?.clip === "string" ? stored.clip : "",
  };
}

function dispose(root) {
  const textures = new Set(), materials = new Set(), geometries = new Set();
  root.traverse((part) => {
    if (part.geometry) geometries.add(part.geometry);
    for (const material of [part.material].flat().filter(Boolean)) {
      materials.add(material);
      for (const value of Object.values(material)) if (value?.isTexture) textures.add(value);
    }
    part.skeleton?.dispose();
  });
  for (const resource of [...textures, ...materials, ...geometries]) resource.dispose();
}

async function pedModel(file) {
  const buffer = await file.arrayBuffer();
  if (/\.ydd$/i.test(file.name)) {
    return {
      scene: buildNativeMeshPreview(parseYdd(buffer), { color: 0x708497, allLods: false }),
      animations: [],
    };
  }
  const manager = new LoadingManager();
  manager.setURLModifier((url) => {
    if (!/^(blob|data):/i.test(url)) throw Error("O PED salvo precisa ter suas texturas incorporadas.");
    return url;
  });
  return new GLTFLoader(manager).parseAsync(buffer, "");
}

export function attachPassengerPreview(scene, inspector, markChanged) {
  const panel = document.createElement("fieldset");
  panel.className = "vehicle-editor";
  panel.innerHTML = `
    <legend>Prévia do personagem</legend>
    <label>PED cadastrado<select id="ped-preview-library" class="full">
      <option value="">Selecionar PED…</option>
      <option value="male">Masculino</option>
      <option value="female">Feminino</option>
    </select></label>
    <button id="ped-preview-reload" type="button" class="full">Recarregar da biblioteca</button>
    <label class="label-row">Mostrar no assento selecionado<input id="ped-preview-show" type="checkbox" checked></label>
    <label>Animação do PED<select id="ped-preview-clip" class="full"></select></label>
    <p class="help" id="ped-preview-status" role="status"></p>
    <div class="transform-grid">
      <label>Deslocamento X<input id="ped-preview-x" type="number" min="-10" max="10" step=".01"></label>
      <label>Deslocamento Y<input id="ped-preview-y" type="number" min="-10" max="10" step=".01"></label>
      <label>Deslocamento Z<input id="ped-preview-z" type="number" min="-10" max="10" step=".01"></label>
      <label>Inclinação X (°)<input id="ped-preview-rx" type="number" min="-360" max="360" step="1"></label>
      <label>Giro Y (°)<input id="ped-preview-ry" type="number" min="-360" max="360" step="1"></label>
      <label>Inclinação Z (°)<input id="ped-preview-rz" type="number" min="-360" max="360" step="1"></label>
    </div>
    <button id="ped-preview-reset" type="button" class="full">Zerar ajuste da prévia</button>
    <p class="help">A prévia usa o PED de referência salvo em Malhas ou no Conversor. A posição exportada do assento é a do marcador no 3D.</p>`;
  const seatPanel = document.querySelector("#seat-editor");
  seatPanel.after(panel);
  const $ = (id) => panel.querySelector("#ped-preview-" + id);
  const library = $("library"), show = $("show"), clip = $("clip"), status = $("status");
  const fieldGroups = [["x", "y", "z"], ["rx", "ry", "rz"]];
  const seatList = seatPanel.querySelector("#seat-plan");
  const anchor = new Group(), pose = new Group(), offset = new Vector3();
  anchor.matrixAutoUpdate = false;
  anchor.visible = false;
  anchor.add(pose);
  scene.add(anchor);
  let asset, mixer, activeSeat;
  let clips = [], activeClip = "", requestedPed = "", requestNumber = 0;
  function selected() {
    return seatList.value === "" ? null : inspector.seatPlan[Number(seatList.value)];
  }
  function syncClips() {
    const { clip: saved } = settings(selected());
    clip.replaceChildren(new Option("Pose do modelo", ""), ...clips.map(({ id, animation }, index) =>
      new Option(animation.name || `Animação ${index + 1}`, id),
    ));
    clip.value = clips.some(({ id }) => id === saved) ? saved : "";
    clip.disabled = !clips.length;
  }
  function clear() {
    if (asset) {
      mixer.stopAllAction();
      mixer.uncacheRoot(asset.children[0]);
      asset.removeFromParent();
      dispose(asset);
      asset = mixer = null;
    }
    activeClip = "";
    clips = [];
    syncClips();
  }
  async function load(gender) {
    requestedPed = gender;
    const request = ++requestNumber;
    clear();
    if (!gender) {
      status.textContent = "";
      return;
    }
    status.textContent = "Carregando PED da biblioteca…";
    let imported;
    try {
      const file = await readPed(gender);
      if (request !== requestNumber) return;
      if (!file) {
        status.textContent = "Nenhum PED salvo neste gênero. Carregue o PED de referência em Malhas ou no Conversor.";
        return;
      }
      const result = await pedModel(file);
      imported = result.scene;
      if (request !== requestNumber) return;
      const bounds = new Box3().setFromObject(imported);
      const size = bounds.getSize(new Vector3());
      const extent = size.y >= .001 ? size.y : Math.max(size.x, size.z);
      if (bounds.isEmpty() || !Number.isFinite(size.length()) || extent < .001)
        throw Error("O PED salvo precisa conter uma malha com dimensões válidas.");
      const center = bounds.getCenter(new Vector3());
      const container = new Group();
      container.scale.setScalar(1.75 / extent);
      container.position.set(-center.x, -bounds.min.y - size.y * .52, -center.z).multiplyScalar(container.scale.x);
      container.add(imported);
      asset = container;
      mixer = new AnimationMixer(imported);
      imported = null;
      clips = result.animations.map((animation, index) => ({ id: `${file.name}:${index}`, animation }));
      syncClips();
      status.textContent = clips.length
        ? `${file.name} · ${clips.length} animação(ões)`
        : `${file.name} · pose estática`;
    } catch (error) {
      if (request === requestNumber) status.textContent = error.message;
    } finally {
      if (imported) dispose(imported);
    }
  }
  function sync() {
    const seat = selected(), config = settings(seat);
    activeSeat = seat;
    panel.disabled = !seat;
    library.value = config.ped;
    $("reload").disabled = !config.ped;
    if (requestedPed !== config.ped) void load(config.ped);
    else syncClips();
    fieldGroups.forEach((fields, group) => fields.forEach((id, axis) => {
      $(id).value = (group ? config.angles : config.offset)[axis];
    }));
  }
  function save(patch) {
    const seat = selected();
    if (!seat) return;
    seat.preview = { ...settings(seat), ...patch };
    markChanged();
  }
  library.onchange = () => { save({ ped: library.value }); show.checked = true; sync(); };
  $("reload").onclick = () => load(library.value);
  clip.onchange = () => save({ clip: clip.value });
  fieldGroups.forEach((fields, group) => fields.forEach((id, index) => {
    $(id).oninput = () => {
      const seat = selected(), value = $(id).valueAsNumber;
      if (!seat || !Number.isFinite(value) || value < Number($(id).min) || value > Number($(id).max)) return;
      const key = group ? "angles" : "offset";
      const values = settings(seat)[key];
      values[index] = value;
      save({ [key]: values });
    };
  }));
  $("reset").onclick = () => { save({ offset: [0, 0, 0], angles: [0, 0, 0] }); sync(); };
  sync();
  return {
    render(delta, show3D) {
      const seat = selected();
      if (activeSeat !== seat) sync();
      anchor.visible = Boolean(show3D && inspector.seatEditing && inspector.root && show.checked && seat && asset);
      if (!anchor.visible) return;
      const config = settings(seat);
      if (pose.children[0] !== asset) pose.add(asset);
      inspector.root.updateWorldMatrix(true, false);
      anchor.matrix.copy(inspector.root.matrixWorld);
      anchor.matrixWorldNeedsUpdate = true;
      pose.position.set(...seat.position).add(offset.fromArray(config.offset));
      pose.rotation.set(...config.angles.map(MathUtils.degToRad), "YXZ");
      const next = clips.find(({ id }) => id === config.clip);
      if ((next?.id ?? "") !== activeClip) {
        mixer.stopAllAction();
        if (next) mixer.clipAction(next.animation).play();
        activeClip = next?.id ?? "";
      }
      mixer.update(Math.min(delta, .05));
    },
  };
}
