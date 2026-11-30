import * as THREE from "three";
import { previewBindMatrix } from "./ydd-export.js";

export function buildNativeMeshPreview(doc, { color, allLods = true }) {
  const group = new THREE.Group();
  for (const d of doc.drawables) {
    const drawable = new THREE.Group();
    drawable.name = d.name;
    group.add(drawable);
    const count = allLods ? d.lods.length : 1;
    for (let lod = 0; lod < count; lod++) {
      const lodGroup = new THREE.Group();
      lodGroup.name = `LOD ${d.lods[lod]}`;
      lodGroup.visible = lod === 0;
      drawable.add(lodGroup);
      d.readLod(lod).forEach((data, i) => {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.BufferAttribute(data.positions, 3));
        geometry.setAttribute("uv", new THREE.BufferAttribute(data.uvs, 2));
        geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));
        if (data.normals)
          geometry.setAttribute("normal", new THREE.BufferAttribute(data.normals, 3));
        else geometry.computeVertexNormals();
        if (!data.hasSkin && d.skeletonPointer != null)
          geometry.applyMatrix4(previewBindMatrix(doc.resource, d.skeletonPointer, data.boneIndex));
        const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
          color, roughness: 0.8, side: THREE.DoubleSide,
        }));
        mesh.userData.diffuseName = d.shaders[data.shaderIndex]?.diffuseName;
        mesh.name = `mesh_${i} · ${mesh.userData.diffuseName || "material " + data.shaderIndex}`;
        lodGroup.add(mesh);
      });
    }
  }
  return group;
}
