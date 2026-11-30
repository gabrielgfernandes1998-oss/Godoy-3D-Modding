import { Float32BufferAttribute } from "three";
import { rememberProjectionMaterials } from "./frame.js";

function isEditableMap(map) {
  const image = map?.image;
  return image?.width > 0 && image.height > 0 && image.width <= 8192 && image.height <= 8192 &&
    image.width * image.height <= 16777216 && map.channel === 0 &&
    !map.rotation && !map.offset.x && !map.offset.y && map.repeat.x === 1 && map.repeat.y === 1 &&
    !map.isCompressedTexture && !map.isDataTexture;
}

// glTF samples from the top of its image; the editor uses a flipped canvas upload.
// Convert only the in-memory paint coordinates, keeping the original GLB intact.
export function prepareGltfPaint(gltf, material, { fileUVs, embedded }) {
  rememberProjectionMaterials(gltf.scene, gltf.parser);
  const meshes = [];
  gltf.scene.traverse((mesh) => {
    if (mesh.isMesh) meshes.push(mesh);
  });
  const paintableMeshes = meshes.filter((mesh) => mesh.geometry.attributes.uv);
  if (!paintableMeshes.length)
    throw Error("O modelo precisa conter malhas com coordenadas UV.");
  const originalMap = fileUVs && embedded
    ? paintableMeshes.map((mesh) => mesh.material?.map).find(isEditableMap)
    : null;
  const paintMeshes = originalMap ? paintableMeshes.filter((mesh) =>
    mesh.material?.map?.source === originalMap.source && isEditableMap(mesh.material.map),
  ) : paintableMeshes;
  // Some GLBs reuse one geometry with different materials. Keep the non-paint mesh UVs as authored.
  const targets = new Set(paintMeshes);
  const retainedGeometry = new Set(meshes.filter((mesh) => !targets.has(mesh)).map((mesh) => mesh.geometry));
  const paintGeometry = new Map();
  for (const mesh of paintMeshes) {
    if (fileUVs) {
      const source = mesh.geometry;
      if (!paintGeometry.has(source)) {
        const uv = source.attributes.uv;
        const values = new Float32Array(uv.count * 2);
        for (let i = 0; i < uv.count; i++) {
          values[i * 2] = uv.getX(i);
          values[i * 2 + 1] = 1 - uv.getY(i);
        }
        const painted = retainedGeometry.has(source) ? source.clone() : source;
        painted.setAttribute("uv", new Float32BufferAttribute(values, 2));
        paintGeometry.set(source, painted);
      }
      mesh.geometry = paintGeometry.get(source);
    }
    mesh.material = material;
  }
  return { source: originalMap?.image, otherMaterials: paintMeshes.length !== meshes.length };
}
