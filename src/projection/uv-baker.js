import {
  AddEquation, Box3, BufferGeometry, Color, DepthTexture, DoubleSide, CustomBlending,
  LinearFilter, Matrix4, Mesh, MeshDepthMaterial, NearestFilter, NoBlending,
  OneFactor, OrthographicCamera, PlaneGeometry, Scene, ShaderMaterial, Texture,
  UnsignedIntType, Vector2, Vector3, WebGLRenderTarget,
} from "three";
import { projectorFrame } from "./frame.js";

const uvVertex = `
  uniform vec2 tile;
  varying vec3 world;
  void main() {
    world = (modelMatrix * vec4(position, 1.0)).xyz;
    gl_Position = vec4((uv - tile) * 2.0 - 1.0, 0.0, 1.0);
  }
`;
const bakeFragment = `
  uniform mat4 projector;
  uniform vec3 direction;
  uniform vec3 projectorU;
  uniform vec3 projectorV;
  uniform vec2 depthTexel;
  uniform float facing;
  uniform sampler2D projectorDepth;
  uniform sampler2D sourceImage;
  uniform bool visibleOnly;
  uniform bool flipX;
  uniform bool flipY;
  varying vec3 world;
  bool isVisible(vec3 p, vec2 slope) {
    // Compare the same surface plane at the depth sample, including on steep faces.
    vec2 nearest = min((floor(p.xy / depthTexel) + 0.5) * depthTexel, 1.0 - 0.5 * depthTexel);
    float z = p.z + dot(slope, nearest - p.xy);
    // The rasterizer rounds vertex positions to subpixel coordinates in the depth pass.
    float epsilon = 0.00015 + 0.15 * dot(abs(slope), depthTexel);
    if (z <= texture2D(projectorDepth, nearest).r + epsilon) return true;
    // A texel center can lie across a fold even though this triangle is visible.
    vec2 corner = (floor(p.xy / depthTexel - 0.5) + 0.5) * depthTexel;
    for (int j = 0; j < 2; j++) {
      for (int i = 0; i < 2; i++) {
        vec2 sampleUV = corner + vec2(float(i), float(j)) * depthTexel;
        if (any(lessThan(sampleUV, vec2(0.0))) || any(greaterThan(sampleUV, vec2(1.0)))) continue;
        float plane = p.z + dot(slope, sampleUV - p.xy);
        if (abs(plane - texture2D(projectorDepth, sampleUV).r) <= epsilon) return true;
      }
    }
    return false;
  }
  void main() {
    vec3 p = (projector * vec4(world, 1.0)).xyz * 0.5 + 0.5;
    if (any(lessThan(p, vec3(0.0))) || any(greaterThan(p, vec3(1.0)))) discard;
    vec3 normal = normalize(cross(dFdx(world), dFdy(world))) * (gl_FrontFacing ? facing : -facing);
    float angle = dot(normal, direction);
    if (angle <= 0.015) discard;
    if (visibleOnly && !isVisible(p, vec2(dot(normal, projectorU), dot(normal, projectorV)) / angle)) discard;
    vec2 sampleUv = vec2(flipX ? 1.0 - p.x : p.x, flipY ? 1.0 - p.y : p.y);
    vec4 ink = texture2D(sourceImage, sampleUv);
    if (ink.a < 0.5 / 255.0) discard;
    gl_FragColor = vec4(ink.rgb / ink.a, ink.a);
  }
`;
const quadVertex = `
  varying vec2 atlasUV;
  void main() {
    atlasUV = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;
const paddingFragment = `
  uniform sampler2D ink;
  uniform sampler2D coverage;
  uniform vec2 pixel;
  varying vec2 atlasUV;
  void main() {
    vec4 color = texture2D(ink, atlasUV);
    if (texture2D(coverage, atlasUV).r < 0.1) {
      // Extend the closest painted edge into unused atlas texels only.
      float distance = 99.0;
      for (int y = -2; y <= 2; y++) {
        for (int x = -2; x <= 2; x++) {
          vec2 delta = vec2(float(x), float(y));
          vec2 neighbor = atlasUV + delta * pixel;
          vec4 candidate = texture2D(ink, neighbor);
          float d = dot(delta, delta);
          if (candidate.a > 0.0 && d < distance) {
            color = candidate;
            distance = d;
          }
        }
      }
    }
    gl_FragColor = color;
  }
`;
const overlapFragment = `
  uniform sampler2D ink;
  uniform sampler2D coverage;
  uniform vec2 size;
  void main() {
    vec2 start = floor(gl_FragCoord.xy) * 8.0;
    for (int y = 0; y < 8; y++) {
      for (int x = 0; x < 8; x++) {
        vec2 coord = start + vec2(float(x), float(y));
        if (any(greaterThanEqual(coord, size))) continue;
        vec2 uv = (coord + 0.5) / size;
        if (texture2D(coverage, uv).r > 0.3 && texture2D(ink, uv).a > 0.0) {
          gl_FragColor = vec4(1.0);
          return;
        }
      }
    }
    gl_FragColor = vec4(0.0);
  }
`;
const uniforms = (values) =>
  Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { value }]));
const material = (vertexShader, fragmentShader, values, extra = {}) =>
  new ShaderMaterial({
    vertexShader, fragmentShader, uniforms: uniforms(values), side: DoubleSide,
    depthTest: false, depthWrite: false, blending: NoBlending, toneMapped: false, ...extra,
  });
const target = () => new WebGLRenderTarget(1, 1, {
  minFilter: NearestFilter, magFilter: NearestFilter, depthBuffer: false,
});
const proxy = (geometry) => {
  const mesh = new Mesh(geometry);
  mesh.matrixAutoUpdate = false;
  mesh.frustumCulled = false;
  return mesh;
};

function tileOffsets(geometry) {
  const uv = geometry.getAttribute("uv"), index = geometry.getIndex();
  if (!uv) return [];
  const { start, count } = geometry.drawRange;
  const end = Math.min(index?.count ?? uv.count, start + count);
  let left = Infinity, bottom = Infinity, right = -Infinity, top = -Infinity;
  for (let i = start; i < end; i++) {
    const v = index ? index.getX(i) : i;
    const x = uv.getX(v), y = uv.getY(v);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw Error("O modelo contém coordenadas UV inválidas.");
    left = Math.min(left, x); bottom = Math.min(bottom, y);
    right = Math.max(right, x); top = Math.max(top, y);
  }
  const u0 = Math.floor(left), u1 = Math.ceil(right);
  const v0 = Math.floor(bottom), v1 = Math.ceil(top);
  if (!Number.isFinite(left) || u1 === u0 || v1 === v0) return [];
  if ((u1 - u0) * (v1 - v0) > 64 || Math.max(Math.abs(u0), Math.abs(v0), Math.abs(u1), Math.abs(v1)) > 65536)
    throw Error("A textura usa repetições UV demais para a projeção 3D.");
  const offsets = [];
  for (let y = v0; y < v1; y++)
    for (let x = u0; x < u1; x++) offsets.push(new Vector2(x, y));
  return offsets;
}

function partMaterials(mesh) {
  if (mesh.userData.projectionMaterials?.length) return mesh.userData.projectionMaterials;
  const index = mesh.userData.shaderIndex;
  return [{
    id: index === undefined ? "model" : `native:${index}`,
    name: index === undefined ? "Material do modelo" :
      `Material ${index} · ${mesh.userData.diffuseName || "textura ativa"}`,
  }];
}

function geometryParts(mesh) {
  const geometry = mesh.geometry;
  const materials = partMaterials(mesh);
  if (materials.length === 1 || !geometry.groups.length)
    return [{ geometry, material: materials[0] }];
  return geometry.groups.flatMap(({ start, count, materialIndex }) => {
    const slot = materials[materialIndex];
    if (!slot) return [];
    const from = Math.max(start, geometry.drawRange.start);
    const end = Math.min(start + count, geometry.drawRange.start + geometry.drawRange.count);
    if (end <= from) return [];
    const part = new BufferGeometry();
    part.attributes = geometry.attributes;
    part.setIndex(geometry.index);
    part.setDrawRange(from, end - from);
    return [{ geometry: part, material: slot }];
  });
}

export class UVProjectionBaker {
  constructor(renderer, getModel, usesActiveTexture) {
    this.renderer = renderer;
    this.getModel = getModel;
    this.usesActiveTexture = usesActiveTexture;
    this.depthScene = new Scene();
    this.atlasScene = new Scene();
    this.quadScene = new Scene();
    this.camera = new OrthographicCamera();
    this.quadCamera = new OrthographicCamera();
    this.quad = new Mesh(new PlaneGeometry(2, 2));
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
    this.depthMaterial = new MeshDepthMaterial({ side: DoubleSide });
    this.depth = new WebGLRenderTarget(1, 1, {
      depthTexture: new DepthTexture(1, 1, UnsignedIntType),
      minFilter: NearestFilter, magFilter: NearestFilter,
    });
    this.source = new Texture();
    this.source.premultiplyAlpha = true;
    this.source.minFilter = LinearFilter;
    this.source.generateMipmaps = false;
    this.ink = target();
    this.padded = target();
    this.overlap = target();
    // One atlas cache per quality keeps rapid preview and full-size bakes independent.
    this.atlases = [0, 1].map(() => ({ coverage: target() }));
    this.coverageMaterial = material(uvVertex, "void main(){gl_FragColor=vec4(0.2,0.0,0.0,0.0);}", {
      tile: new Vector2(),
    }, { transparent: true, forceSinglePass: true, blending: CustomBlending, blendEquation: AddEquation, blendSrc: OneFactor, blendDst: OneFactor });
    this.bakeMaterial = material(uvVertex, bakeFragment, {
      tile: new Vector2(), projector: new Matrix4(), direction: new Vector3(), facing: 1,
      projectorU: new Vector3(), projectorV: new Vector3(), depthTexel: new Vector2(),
      projectorDepth: this.depth.depthTexture, sourceImage: this.source,
      visibleOnly: true, flipX: false, flipY: false,
    });
    this.paddingMaterial = material(quadVertex, paddingFragment, {
      ink: this.ink.texture, coverage: null, pixel: new Vector2(),
    });
    this.overlapMaterial = material(quadVertex, overlapFragment, {
      ink: this.ink.texture, coverage: null, size: new Vector2(),
    });
    this.entries = new Map();
    this.pixels = 0;
    this.bounds = new Box3();
  }

  syncModel() {
    const model = this.getModel();
    if (model === this.model) return;
    for (const { slots } of this.parts || [])
      for (const part of slots) if (part.wrapper) part.geometry.dispose();
    this.model = model;
    this.parts = [];
    this.entries.clear();
    this.pixels = 0;
    for (const atlas of this.atlases) atlas.key = null;
    let id = 0;
    model?.updateWorldMatrix(true, true);
    this.bounds.makeEmpty();
    model?.traverseVisible((mesh) => {
      if (!mesh.isMesh || mesh.userData.editorHelper) return;
      const slots = geometryParts(mesh).map((part) => ({
        ...part, wrapper: part.geometry !== mesh.geometry,
      }));
      this.parts.push({ id: id++, mesh, depth: proxy(mesh.geometry), slots });
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      this.bounds.union(mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld));
    });
  }

  materials() {
    this.syncModel();
    const slots = new Map();
    for (const { mesh, slots: parts } of this.parts)
      if (this.usesActiveTexture(mesh))
        for (const part of parts) slots.set(part.material.id, part.material.name);
    return [...slots].map(([id, name]) => ({ id, name }));
  }

  checkUVs() {
    for (const { mesh, slots } of this.parts)
      if (this.usesActiveTexture(mesh))
        for (const part of slots) part.offsets ??= tileOffsets(part.geometry);
  }

  atlasPass(parts, shader, filter) {
    this.atlasScene.clear();
    for (const { mesh, slots } of parts) {
      for (const part of slots) {
        if (filter && !filter.has(part.material.id)) continue;
        part.offsets ??= tileOffsets(part.geometry);
        part.tiles ??= part.offsets.map((tile) => {
          const instance = proxy(part.geometry);
          instance.onBeforeRender = (_renderer, _scene, _camera, _geometry, mat) => {
            mat.uniforms.tile.value.copy(tile);
            mat.uniformsNeedUpdate = true;
          };
          return instance;
        });
        for (const instance of part.tiles) {
          instance.material = shader;
          instance.matrix.copy(mesh.matrixWorld);
          instance.matrixWorldNeedsUpdate = true;
          this.atlasScene.add(instance);
        }
      }
    }
  }

  pass(output, scene, camera) {
    this.renderer.setRenderTarget(output);
    this.renderer.clear();
    this.renderer.render(scene, camera);
  }

  depthAt(projection, frame) {
    if (!projection.autoDepth || this.bounds.isEmpty()) return projection.depth;
    const center = this.bounds.getCenter(new Vector3()).sub(frame.center);
    const size = this.bounds.getSize(new Vector3()), { x, y, z } = frame.normal;
    const radius = (size.x * Math.abs(x) + size.y * Math.abs(y) + size.z * Math.abs(z)) / 2;
    return Math.max(.005, Math.abs(center.dot(frame.normal)) + radius + .002);
  }

  bake(layer, source, width, height, preview) {
    this.syncModel();
    const parts = this.parts.filter(({ mesh }) => this.usesActiveTexture(mesh));
    if (!source || !parts.length || !this.model?.children.length) return null;
    const scale = preview ? Math.min(1, 512 / Math.max(width, height)) : 1;
    const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
    const atlasKey = `${w}:${h}:${parts.map(({ id }) => id).join(",")}`;
    const projection = layer.projection;
    const key = JSON.stringify([atlasKey, preview, projection, layer.rotation, layer.flipX, layer.flipY]);
    const cached = this.entries.get(layer);
    if (cached?.key === key && cached.source === source) {
      this.entries.delete(layer);
      this.entries.set(layer, cached);
      return cached;
    }
    const max = this.renderer.capabilities.maxTextureSize;
    if (w > max || h > max || source.width > max || source.height > max)
      throw Error(`A GPU suporta texturas de até ${max} pixels por lado.`);

    const renderer = this.renderer;
    const currentTarget = renderer.getRenderTarget();
    const clearColor = renderer.getClearColor(new Color()), clearAlpha = renderer.getClearAlpha();
    const autoClear = renderer.autoClear;
    const atlas = this.atlases[preview ? 1 : 0];
    let sharedUV = false, painted = false;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    try {
      renderer.autoClear = false;
      renderer.setClearColor(0, 0);
      const frame = projectorFrame(this.model.children[0], projection, layer.rotation ?? 0);
      const depth = this.depthAt(projection, frame);
      const camera = this.camera;
      camera.position.copy(frame.center).addScaledVector(frame.normal, depth + .001);
      camera.quaternion.copy(frame.rotation);
      camera.left = -projection.width / 2;
      camera.right = projection.width / 2;
      camera.bottom = -projection.height / 2;
      camera.top = projection.height / 2;
      camera.near = .001;
      camera.far = depth * 2 + .001;
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld(true);
      if (projection.visibleOnly) {
        const depthSize = preview ? 384 : 1024;
        this.depth.setSize(depthSize, depthSize);
        this.depthScene.clear();
        for (const { mesh, depth } of this.parts) {
          depth.material = this.depthMaterial;
          depth.matrix.copy(mesh.matrixWorld);
          depth.matrixWorldNeedsUpdate = true;
          this.depthScene.add(depth);
        }
        this.pass(this.depth, this.depthScene, camera);
      }
      if (atlas.key !== atlasKey) {
        atlas.coverage.setSize(w, h);
        this.atlasPass(parts, this.coverageMaterial);
        this.pass(atlas.coverage, this.atlasScene, this.quadCamera);
        atlas.key = atlasKey;
      }
      if (this.source.image !== source) {
        this.source.image = source;
        this.source.needsUpdate = true;
      }
      const props = this.bakeMaterial.uniforms;
      props.projector.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      props.direction.value.copy(frame.normal);
      props.facing.value = projection.facing;
      props.projectorU.value.set(1, 0, 0).applyQuaternion(frame.rotation).multiplyScalar(projection.width / (depth * 2));
      props.projectorV.value.set(0, 1, 0).applyQuaternion(frame.rotation).multiplyScalar(projection.height / (depth * 2));
      props.depthTexel.value.set(1 / this.depth.width, 1 / this.depth.height);
      props.visibleOnly.value = projection.visibleOnly;
      props.flipX.value = Boolean(layer.flipX);
      props.flipY.value = Boolean(layer.flipY);
      this.ink.setSize(w, h);
      this.atlasPass(parts, this.bakeMaterial, projection.materials && new Set(projection.materials));
      this.pass(this.ink, this.atlasScene, this.quadCamera);
      this.padded.setSize(w, h);
      this.paddingMaterial.uniforms.coverage.value = atlas.coverage.texture;
      this.paddingMaterial.uniforms.pixel.value.set(1 / w, 1 / h);
      this.quad.material = this.paddingMaterial;
      this.pass(this.padded, this.quadScene, this.quadCamera);
      const pixels = new Uint8Array(w * h * 4);
      renderer.readRenderTargetPixels(this.padded, 0, 0, w, h, pixels);
      const ctx = canvas.getContext("2d");
      const rgba = ctx.createImageData(w, h);
      const stride = w * 4;
      for (let y = 0; y < h; y++)
        rgba.data.set(pixels.subarray(y * stride, (y + 1) * stride), (h - y - 1) * stride);
      ctx.putImageData(rgba, 0, 0);
      for (let i = 3; i < pixels.length; i += 4) {
        if (pixels[i]) { painted = true; break; }
      }
      if (painted && !preview) {
        const dw = Math.ceil(w / 8), dh = Math.ceil(h / 8);
        this.overlap.setSize(dw, dh);
        this.overlapMaterial.uniforms.coverage.value = atlas.coverage.texture;
        this.overlapMaterial.uniforms.size.value.set(w, h);
        this.quad.material = this.overlapMaterial;
        this.pass(this.overlap, this.quadScene, this.quadCamera);
        const flags = new Uint8Array(dw * dh * 4);
        renderer.readRenderTargetPixels(this.overlap, 0, 0, dw, dh, flags);
        sharedUV = flags.some((n) => n !== 0);
      }
    } finally {
      renderer.setRenderTarget(currentTarget);
      renderer.setClearColor(clearColor, clearAlpha);
      renderer.autoClear = autoClear;
    }
    if (cached) this.pixels -= cached.canvas.width * cached.canvas.height;
    this.entries.delete(layer);
    while (this.entries.size && this.pixels + w * h > 33554432) {
      const [old, entry] = this.entries.entries().next().value;
      this.pixels -= entry.canvas.width * entry.canvas.height;
      this.entries.delete(old);
    }
    const result = { canvas, key, source, painted, sharedUV, preview };
    this.entries.set(layer, result);
    this.pixels += w * h;
    return result;
  }
}
