import { Matrix3, Matrix4, Quaternion, Vector3 } from "three";

const axes = (normal, up) => {
  const tangent = up.clone().addScaledVector(normal, -up.dot(normal));
  if (tangent.lengthSq() < 1e-8) {
    tangent.set(Math.abs(normal.y) < 0.9 ? 0 : 1, Math.abs(normal.y) < 0.9 ? 1 : 0, 0);
    tangent.addScaledVector(normal, -tangent.dot(normal));
  }
  tangent.normalize();
  return tangent;
};

export function projectionAnchor(reference, hit, camera, previous) {
  reference.updateWorldMatrix(true, false);
  camera.updateMatrixWorld();
  const local = reference.matrixWorld.clone().invert();
  const normal = hit.face.normal.clone().applyNormalMatrix(new Matrix3().getNormalMatrix(hit.object.matrixWorld));
  const towardCamera = camera.isPerspectiveCamera
    ? camera.getWorldPosition(new Vector3()).sub(hit.point)
    : new Vector3().setFromMatrixColumn(camera.matrixWorld, 2);
  const facing = normal.dot(towardCamera) < 0 ? -1 : 1;
  normal.multiplyScalar(facing);
  const up = previous
    ? new Vector3().fromArray(previous.up).transformDirection(reference.matrixWorld)
    : new Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
  return {
    center: hit.point.clone().applyMatrix4(local).toArray(),
    normal: normal.applyNormalMatrix(new Matrix3().getNormalMatrix(local)).toArray(),
    up: up.transformDirection(local).toArray(),
    facing,
  };
}

export function projectorFrame(reference, projection, angle) {
  reference.updateWorldMatrix(true, false);
  const { center, normal, up } = projection;
  const matrix = reference.matrixWorld;
  const worldCenter = new Vector3().fromArray(center).applyMatrix4(matrix);
  const worldNormal = new Vector3().fromArray(normal).applyNormalMatrix(new Matrix3().getNormalMatrix(matrix));
  const worldUp = axes(worldNormal, new Vector3().fromArray(up).transformDirection(matrix));
  const rotation = new Quaternion().setFromRotationMatrix(
    new Matrix4().makeBasis(new Vector3().crossVectors(worldUp, worldNormal), worldUp, worldNormal),
  );
  rotation.multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -angle * Math.PI / 180));
  return { center: worldCenter, normal: worldNormal, rotation };
}

export function validateProjection(value) {
  if (value === undefined) return undefined;
  const vector = (v) => Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n) && Math.abs(n) <= 1e9);
  const direction = (v) => vector(v) && v.some((n) => Math.abs(n) > 1e-6) && v.every((n) => Math.abs(n) <= 2);
  if (
    !value || !vector(value.center) || !direction(value.normal) || !direction(value.up) ||
    ![1, -1].includes(value.facing) || typeof value.visibleOnly !== "boolean" ||
    ![value.width, value.height, value.depth].every((n) => Number.isFinite(n) && n >= 0.005 && n <= 10) ||
    !(value.materials === null ||
      (Array.isArray(value.materials) && value.materials.length <= 1024 &&
        value.materials.every((id) => typeof id === "string" && id.length <= 80)))
  ) throw Error("Projeção 3D inválida no projeto.");
  const { center, normal, up, facing, visibleOnly, width, height, depth, materials } = value;
  return { center, normal, up, facing, visibleOnly, width, height, depth, materials };
}

export function rememberProjectionMaterials(asset, parser) {
  const materials = new Map();
  asset.traverse((mesh) => {
    if (!mesh.isMesh) return;
    mesh.userData.projectionMaterials = [mesh.material].flat().map((material) => {
      if (!materials.has(material)) {
        const index = parser?.associations.get(material)?.materials ?? materials.size;
        materials.set(material, { id: `gltf:${index}`, name: material?.name || `Material ${index + 1}` });
      }
      return materials.get(material);
    });
  });
}
