const $ = id => document.getElementById(id);
const canvas = $("viewport");
const gl = canvas.getContext("webgl2", { alpha: true, antialias: true });
const maskStem = name => {
  const stem = name.split("/").at(-1).toLowerCase().replace(/\.[^.]+$/, "");
  const combined = stem.match(/^(.+?)[_ -](?:diffuse|diff|basecolor|base_color|albedo)[-](.+?)[_ -](?:alpha|opacity|mask)(?:[_ -](?:1k|2k|4k))?$/);
  return (combined && combined[1] === combined[2] ? combined[1] : stem)
    .replace(/(?:[_ -](?:diffuse|diff|basecolor|base_color|albedo|alpha|opacity|mask|1k|2k|4k))+$/g, "");
};
const maskKey = name => {
  const stem = name.split("/").at(-1).toLowerCase().replace(/\.(?:png|jpe?g|webp|bmp)$/i, "");
  const combined = stem.match(/-(.+?)[_ -](?:alpha|opacity|mask)(?:[_ -](?:1k|2k|4k))?$/);
  return combined ? combined[1] : maskStem(name);
};
const slots = [
  ["base", "Base color"], ["normal", "Normal"], ["roughness", "Roughness"],
  ["metallic", "Metallic"], ["ao", "Ambient occlusion"], ["emissive", "Emissive"],
  ["packed", "Packed PBR (ORM / ARM / RMA / MRA)"], ["alpha", "Alpha mask"],
];
const presets = {
  studio: [[4, 3.6, 3.2], [1.5, 1.9, 2.7], [.38, .42, .55], [1.7, 1.6, 1.45], [.58, .72, 1.1]],
  neon: [[4, .6, 5], [.15, 4, 5], [.25, .07, .48], [1.9, .3, 2.5], [.05, 1.8, 2.4]],
  sunset: [[5, 2.4, .8], [1, .8, 2], [.58, .29, .16], [2.6, 1.3, .45], [.55, .45, 1]],
};
let model, loadVersion = 0, environment = "studio";
const textureSources = new WeakMap();
const bitmapOptions = { colorSpaceConversion: "none", premultiplyAlpha: "none" };
let yaw = .55, pitch = .25, zoom = 1, rotating = false;

try {
  if (!gl) throw new Error("WebGL 2 is required to display models.");
  start();
} catch (error) {
  $("status").textContent = error.message;
}

function start() {
  const program = gl.createProgram();
  const shaders = [vertexSource(), fragmentSource()];
  [gl.VERTEX_SHADER, gl.FRAGMENT_SHADER].forEach((type, index) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, shaders[index]);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  });
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  const uniforms = Object.fromEntries(
    ["world", "center", "scale", "camera", "right", "up", "forward", "aspect", "exposure",
      "keyLight", "fillLight", "skyTop", "skyKey", "skyRim", "baseFactor", "emissiveFactor",
      "roughnessFactor", "metallicFactor", "normalScale", "aoStrength", "alphaMode", "cutoff",
      "unlit", "channels", "uvSet", "packedLayout",
      ...slots.map(([key]) => key + "Map")
    ].map(name => [name, gl.getUniformLocation(program, name === "channels" || name === "uvSet" ? name + "[0]" : name)])
  );
  const white = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, white);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
  slots.forEach(([key], index) => gl.uniform1i(uniforms[key + "Map"], index));
  gl.enable(gl.DEPTH_TEST);
  gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  const pointers = new Map();
  canvas.onpointerdown = event => {
    if (event.button !== 0) return;
    canvas.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, [event.clientX, event.clientY]);
  };
  canvas.onpointermove = event => {
    const previous = pointers.get(event.pointerId);
    if (!previous) return;
    const point = [event.clientX, event.clientY];
    const other = [...pointers].find(([id]) => id !== event.pointerId)?.[1];
    if (other) {
      const before = Math.hypot(previous[0] - other[0], previous[1] - other[1]);
      const after = Math.hypot(point[0] - other[0], point[1] - other[1]);
      if (before && after) changeZoom(before / after);
    } else {
      yaw -= (point[0] - previous[0]) * .009;
      pitch = Math.max(-1.55, Math.min(1.55, pitch + (point[1] - previous[1]) * .009));
    }
    pointers.set(event.pointerId, point);
  };
  canvas.onlostpointercapture = event => pointers.delete(event.pointerId);
  canvas.addEventListener("wheel", event => {
    event.preventDefault();
    changeZoom(Math.exp(Math.max(-1, Math.min(1, event.deltaY * .001))));
  }, { passive: false });
  $("frame").onclick = frame;
  $("rotate").onclick = () => $("rotate").setAttribute("aria-pressed", rotating = !rotating);
  const buttons = [...document.querySelectorAll("[data-env]")];
  buttons.forEach(button => button.onclick = () => {
    environment = button.dataset.env;
    buttons.forEach(item => item.setAttribute("aria-pressed", item === button));
  });
  $("exposure").oninput = () => {
    const percentage = Math.round(Number($("exposure").value) * 100) + "%";
    $("exposure-value").value = percentage;
    $("exposure").setAttribute("aria-valuetext", percentage);
  };
  $("reset").onclick = () => {
    loadVersion++;
    $("model-choice").hidden = true;
    $("model-select").onchange = null;
    $("model-select").replaceChildren();
    dispose(model);
    model = undefined;
    $("model-name").textContent = "No model loaded";
    $("materials").hidden = true;
    $("maps").replaceChildren();
    $("status").textContent = "";
    $("texture-status").textContent = "";
    $("texture-size").value = "0";
    $("texture-size-status").textContent = "";
    buttons[0].click();
    $("exposure").value = 1;
    $("exposure").oninput();
    if (rotating) $("rotate").click();
    frame();
  };
  $("texture-size").onchange = refreshTextureSizes;
  $("texture-preview").onclose = event => {
    if (!event.currentTarget.open) $("texture-preview-content").replaceChildren();
  };
  $("material").onchange = () => {
    $("texture-status").textContent = "";
    showMaps();
  };
  $("browse").onclick = () => $("files").click();
  $("browse-textures").onclick = () => $("textures").click();
  $("files").onchange = event => {
    loadModel([...event.target.files].map(file => [file.name, file]));
    event.target.value = "";
  };
  $("textures").onchange = event => {
    applySet([...event.target.files]);
    event.target.value = "";
  };
  document.addEventListener("dragover", event => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  });
  document.addEventListener("drop", async event => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    const entries = [...event.dataTransfer.items].map(item => item.webkitGetAsEntry?.()).filter(Boolean);
    const files = [...event.dataTransfer.files];
    try {
      const assets = entries.some(entry => entry.isDirectory)
        ? (await Promise.all(entries.map(readEntry))).flat()
        : files.map(file => [file.name, file]);
      if (model && !assets.some(([name]) => /\.(glb|gltf)$/i.test(name))) {
        await applySet(assets.map(([, file]) => file));
      } else {
        await loadModel(assets);
      }
    } catch (error) {
      $("status").textContent = error.message;
    }
  });
  let previousTime = 0;
  requestAnimationFrame(function render(now) {
    const ratio = Math.min(devicePixelRatio, 2);
    const width = Math.max(1, Math.round(canvas.clientWidth * ratio));
    const height = Math.max(1, Math.round(canvas.clientHeight * ratio));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    if (rotating && !pointers.size) yaw += Math.min(now - previousTime, 50) * .00045;
    previousTime = now;
    gl.viewport(0, 0, width, height);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (model) {
      const aspect = width / height;
      const distance = 3.25 * zoom / Math.min(aspect, 1);
      const forward = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
      const right = [Math.cos(yaw), 0, -Math.sin(yaw)];
      const up = [-Math.sin(pitch) * Math.sin(yaw), Math.cos(pitch), -Math.sin(pitch) * Math.cos(yaw)];
      gl.uniform3fv(uniforms.camera, forward.map(value => value * distance));
      gl.uniform3fv(uniforms.right, right);
      gl.uniform3fv(uniforms.up, up);
      gl.uniform3fv(uniforms.forward, forward);
      gl.uniform3fv(uniforms.center, model.center);
      gl.uniform1f(uniforms.scale, model.scale);
      gl.uniform1f(uniforms.aspect, aspect);
      gl.uniform1f(uniforms.exposure, Number($("exposure").value));
      const [keyLight, fillLight, skyTop, skyKey, skyRim] = presets[environment];
      gl.uniform3fv(uniforms.keyLight, keyLight);
      gl.uniform3fv(uniforms.fillLight, fillLight);
      gl.uniform3fv(uniforms.skyTop, skyTop);
      gl.uniform3fv(uniforms.skyKey, skyKey);
      gl.uniform3fv(uniforms.skyRim, skyRim);
      for (const primitive of model.primitives) {
        const { material, world, vao, indexed, mode, count } = primitive;
        const { definition, original, overrides } = material;
        const pbr = definition.pbrMetallicRoughness ?? {};
        gl.uniformMatrix4fv(uniforms.world, false, world);
        gl.uniform4fv(uniforms.baseFactor, overrides.base ? [1, 1, 1, pbr.baseColorFactor?.[3] ?? 1] : pbr.baseColorFactor ?? [1, 1, 1, 1]);
        gl.uniform3fv(uniforms.emissiveFactor, overrides.emissive ? [1, 1, 1] : definition.emissiveFactor ?? [0, 0, 0]);
        gl.uniform1f(uniforms.roughnessFactor, overrides.roughness || overrides.packed ? 1 : pbr.roughnessFactor ?? 1);
        gl.uniform1f(uniforms.metallicFactor, overrides.metallic || overrides.packed ? 1 : pbr.metallicFactor ?? 1);
        gl.uniform1f(uniforms.normalScale, overrides.normal ? 1 : definition.normalTexture?.scale ?? 1);
        const packedLayout = overrides.packed?.layout ?? 0;
        gl.uniform1i(uniforms.packedLayout, packedLayout);
        gl.uniform1f(uniforms.aoStrength, overrides.ao || packedLayout ? 1 : definition.occlusionTexture?.strength ?? 1);
        gl.uniform1i(uniforms.alphaMode, definition.alphaMode === "BLEND" ? 2 : definition.alphaMode === "MASK" || overrides.alpha || original.alpha ? 1 : 0);
        gl.uniform1f(uniforms.cutoff, definition.alphaCutoff ?? .5);
        gl.uniform1i(uniforms.unlit, Number(Boolean(definition.extensions?.KHR_materials_unlit)));
        const channels = [], uvSets = [];
        slots.forEach(([key], index) => {
          const usesPackedAO = key === "ao" && !overrides.ao && packedLayout;
          const map = usesPackedAO ? overrides.packed : overrides[key] ?? original[key];
          channels.push(usesPackedAO && packedLayout > 1 ? 2 : map ? 0 : -1);
          uvSets.push(map?.uv ?? (key === "alpha" ? (overrides.base ?? original.base)?.uv : 0) ?? 0);
          gl.activeTexture(gl.TEXTURE0 + index);
          gl.bindTexture(gl.TEXTURE_2D, map?.texture ?? white);
        });
        gl.uniform1iv(uniforms.channels, channels);
        gl.uniform1iv(uniforms.uvSet, uvSets);
        if (definition.doubleSided) gl.disable(gl.CULL_FACE);
        else gl.enable(gl.CULL_FACE);
        gl.frontFace(primitive.mirrored ? gl.CW : gl.CCW);
        if (definition.alphaMode === "BLEND") {
          gl.enable(gl.BLEND);
          gl.depthMask(false);
        }
        gl.bindVertexArray(vao);
        if (indexed) gl.drawElements(mode, count, gl.UNSIGNED_INT, 0);
        else gl.drawArrays(mode, 0, count);
      }
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }
    requestAnimationFrame(render);
  });
}

function frame() {
  yaw = .55;
  pitch = .25;
  zoom = 1;
}

function changeZoom(ratio) {
  zoom = Math.max(.15, Math.min(25, zoom * ratio));
}

async function readEntry(entry, path = "") {
  if (entry.isFile) {
    const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
    return [[path + file.name, file]];
  }
  const reader = entry.createReader();
  const entries = [];
  for (;;) {
    const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    if (!batch.length) break;
    entries.push(...batch);
  }
  return (await Promise.all(entries.map(child => readEntry(child, path + entry.name + "/")))).flat();
}

async function loadModel(assets, selectedPath) {
  if (!assets.length) return;
  const models = assets.filter(([name]) => /\.(glb|gltf)$/i.test(name));
  const version = ++loadVersion;
  const choice = $("model-choice"), select = $("model-select");
  if (selectedPath === undefined) {
    choice.hidden = models.length < 2;
    select.onchange = null;
    select.replaceChildren();
    if (models.length > 1) {
      const placeholder = new Option("Select a model", "");
      placeholder.disabled = true;
      select.append(placeholder, ...models.map(([path]) => new Option(path, path)));
      select.value = "";
      select.onchange = () => loadModel(assets, select.value);
      $("status").textContent = "";
      return;
    }
  }
  const selected = selectedPath === undefined ? models[0] : models.find(([path]) => path === selectedPath);
  if (!selected) {
    $("status").textContent = "No .glb or .gltf model was found in the selected files.";
    return;
  }
  const [path, file] = selected;
  const next = { primitives: [], buffers: [], textures: [], arrays: [] };
  $("status").textContent = "Loading " + file.name + "…";
  try {
    await decodeModel(next, path, file, assets);
    if (version !== loadVersion) {
      dispose(next);
      return;
    }
    dispose(model);
    model = next;
    refreshTextureSizes();
    $("model-name").textContent = file.name;
    $("status").textContent = "";
    $("texture-status").textContent = "";
    $("material").replaceChildren(...next.materials.map(material => new Option(material.name)));
    $("materials").hidden = false;
    showMaps();
    frame();
  } catch (error) {
    dispose(next);
    if (version === loadVersion) $("status").textContent = error.message;
  }
}

async function decodeModel(next, path, file, assets) {
  let json, binary;
  if (/\.glb$/i.test(path)) {
    const bytes = await file.arrayBuffer();
    const view = new DataView(bytes);
    if (view.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67 ||
        view.getUint32(4, true) !== 2 || view.getUint32(8, true) !== view.byteLength) {
      throw new Error("Invalid glTF 2.0 binary header.");
    }
    for (let offset = 12; offset < view.byteLength;) {
      const size = view.getUint32(offset, true);
      const type = view.getUint32(offset + 4, true);
      if (offset + 8 + size > view.byteLength) throw new Error("Truncated GLB chunk.");
      const chunk = bytes.slice(offset + 8, offset + 8 + size);
      if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(chunk));
      if (type === 0x004e4942) binary = chunk;
      offset += 8 + size;
    }
  } else {
    json = JSON.parse(await file.text());
  }
  if (json?.asset?.version !== "2.0") throw new Error("This viewer requires glTF 2.0.");
  const unsupported = (json.extensionsRequired ?? []).filter(name => name !== "KHR_materials_unlit");
  if (unsupported.length) throw new Error("Unsupported required extensions: " + unsupported.join(", "));
  const assetMap = new Map(assets);
  const directory = path.slice(0, path.lastIndexOf("/") + 1);
  async function resolve(uri) {
    if (/^data:/i.test(uri)) return (await fetch(uri)).blob();
    const filename = decodeURIComponent(uri.split(/[?#]/, 1)[0]);
    const parts = [];
    for (const part of (directory + filename).split("/")) {
      if (part === "..") parts.pop();
      else if (part && part !== ".") parts.push(part);
    }
    const exact = assetMap.get(parts.join("/"));
    const matches = assets.filter(([name]) => name.split("/").at(-1) === parts.at(-1));
    if (exact) return exact;
    if (matches.length === 1) return matches[0][1];
    throw new Error("Missing or ambiguous companion file: " + filename);
  }
  const buffers = await Promise.all((json.buffers ?? []).map(async (buffer, index) => {
    const data = buffer.uri ? await (await resolve(buffer.uri)).arrayBuffer() : index === 0 ? binary : undefined;
    if (!data || data.byteLength < buffer.byteLength) throw new Error("Missing or truncated model buffer.");
    return data;
  }));
  const viewFor = index => {
    const view = json.bufferViews[index];
    return new DataView(buffers[view.buffer], view.byteOffset ?? 0, view.byteLength);
  };
  const accessors = new Map();
  function accessor(index, indices = false) {
    const key = index + "/" + indices;
    if (accessors.has(key)) return accessors.get(key);
    const entry = json.accessors[index];
    const size = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[entry.type];
    if (!size) throw new Error("Unsupported vertex attribute type: " + entry.type);
    const values = indices ? new Uint32Array(entry.count) : new Float32Array(entry.count * size);
    const types = {
      5120: ["getInt8", 1, 127], 5121: ["getUint8", 1, 255],
      5122: ["getInt16", 2, 32767], 5123: ["getUint16", 2, 65535],
      5125: ["getUint32", 4, 4294967295], 5126: ["getFloat32", 4, 1],
    };
    const [read, bytes, max] = types[entry.componentType];
    const copy = (view, offset, vertex) => {
      for (let component = 0; component < size; component++) {
        const value = view[read](offset + component * bytes, true);
        values[vertex * size + component] = entry.normalized ? Math.max(value / max, -1) : value;
      }
    };
    if (entry.bufferView !== undefined) {
      const data = viewFor(entry.bufferView);
      const stride = json.bufferViews[entry.bufferView].byteStride ?? bytes * size;
      for (let i = 0; i < entry.count; i++) copy(data, (entry.byteOffset ?? 0) + i * stride, i);
    }
    if (entry.sparse) {
      const { indices: sparseIndices, values: sparseValues, count } = entry.sparse;
      const ids = viewFor(sparseIndices.bufferView), data = viewFor(sparseValues.bufferView);
      const [getIndex, indexSize] = types[sparseIndices.componentType];
      for (let i = 0; i < count; i++) {
        const vertex = ids[getIndex]((sparseIndices.byteOffset ?? 0) + i * indexSize, true);
        copy(data, (sparseValues.byteOffset ?? 0) + i * size * bytes, vertex);
      }
    }
    const result = { values, size, count: entry.count };
    accessors.set(key, result);
    return result;
  }
  const embedded = new Map();
  async function originalMap(info) {
    if (!info) return;
    const { index, texCoord = 0 } = info;
    if (texCoord > 1) throw new Error("Texture coordinates above TEXCOORD_1 are unsupported.");
    if (!embedded.has(index)) {
      embedded.set(index, (async () => {
        const textureDef = json.textures[index];
        const source = json.images[textureDef.source];
        const blob = source.uri
          ? await resolve(source.uri)
          : new Blob([viewFor(source.bufferView)], { type: source.mimeType });
        const texture = await uploadTexture(blob, json.samplers?.[textureDef.sampler]);
        next.textures.push(texture);
        const names = [...new Set([textureDef.name, source.name, blob.name].filter(Boolean))];
        return { texture, names };
      })());
    }
    return { ...await embedded.get(index), uv: texCoord };
  }
  const definitions = [...(json.materials ?? []), {}];
  const materials = definitions.map((definition, index) => ({
    name: definition.name || (index === definitions.length - 1 ? "Default material" : "Material " + (index + 1)),
    definition, original: {}, overrides: {}, versions: {}, files: new Set(), hasUV: true,
  }));
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  const geometry = new Map();
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const visiting = new Set();
  function visit(index, parent) {
    if (visiting.has(index)) throw new Error("Invalid cyclic node hierarchy.");
    visiting.add(index);
    const node = json.nodes[index];
    const world = multiply(parent, node.matrix ?? transform(node));
    if (node.mesh !== undefined) {
      for (const source of json.meshes[node.mesh].primitives) {
        const material = materials[source.material ?? materials.length - 1];
        const positions = accessor(source.attributes.POSITION);
        for (let i = 0; i < positions.values.length; i += 3) {
          const [x, y, z] = positions.values.subarray(i, i + 3);
          for (let axis = 0; axis < 3; axis++) {
            const p = x * world[axis] + y * world[axis + 4] + z * world[axis + 8] + world[axis + 12];
            min[axis] = Math.min(p, min[axis]);
            max[axis] = Math.max(p, max[axis]);
          }
        }
        if (!geometry.has(source)) {
          const vao = gl.createVertexArray();
          next.arrays.push(vao);
          gl.bindVertexArray(vao);
          ["POSITION", "NORMAL", "TEXCOORD_0", "TEXCOORD_1", "COLOR_0", "TANGENT"].forEach((name, location) => {
            const attribute = source.attributes[name];
            if (attribute === undefined) {
              gl.vertexAttrib4f(location, location === 4 ? 1 : 0, location === 4 ? 1 : 0, location === 4 ? 1 : 0, 1);
              return;
            }
            const { values, size } = accessor(attribute);
            const buffer = gl.createBuffer();
            next.buffers.push(buffer);
            gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
            gl.bufferData(gl.ARRAY_BUFFER, values, gl.STATIC_DRAW);
            gl.enableVertexAttribArray(location);
            gl.vertexAttribPointer(location, size, gl.FLOAT, false, 0, 0);
          });
          const indexed = source.indices !== undefined;
          let count = positions.count;
          if (indexed) {
            const indices = accessor(source.indices, true);
            const buffer = gl.createBuffer();
            next.buffers.push(buffer);
            gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer);
            gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices.values, gl.STATIC_DRAW);
            count = indices.count;
          }
          geometry.set(source, { vao, indexed, count, mode: source.mode ?? gl.TRIANGLES });
        }
        material.hasUV &&= source.attributes.TEXCOORD_0 !== undefined;
        const mirrored = world[0] * (world[5] * world[10] - world[9] * world[6])
          - world[4] * (world[1] * world[10] - world[9] * world[2])
          + world[8] * (world[1] * world[6] - world[5] * world[2]) < 0;
        next.primitives.push({ ...geometry.get(source), material, world, mirrored });
      }
    }
    for (const child of node.children ?? []) visit(child, world);
    visiting.delete(index);
  }
  const childNodes = new Set((json.nodes ?? []).flatMap(node => node.children ?? []));
  const roots = json.scenes?.[json.scene ?? 0]?.nodes ?? (json.scenes?.length ? [] :
    (json.nodes ?? []).map((_, index) => index).filter(index => !childNodes.has(index)));
  roots.forEach(index => visit(index, identity));
  if (!next.primitives.length || !min.every(Number.isFinite) || !max.every(Number.isFinite)) {
    throw new Error("The selected scene has no renderable geometry.");
  }
  next.center = min.map((value, index) => (value + max[index]) / 2);
  next.scale = 2 / (Math.hypot(...max.map((value, index) => value - min[index])) || 1);
  const used = new Set(next.primitives.map(primitive => primitive.material));
  next.materials = materials.filter(material => used.has(material));
  next.primitives.sort((a, b) => Number(a.material.definition.alphaMode === "BLEND") - Number(b.material.definition.alphaMode === "BLEND"));
  for (const { definition, original } of next.materials) {
    const pbr = definition.pbrMetallicRoughness ?? {};
    original.base = await originalMap(pbr.baseColorTexture);
    original.packed = await originalMap(pbr.metallicRoughnessTexture);
    original.normal = await originalMap(definition.normalTexture);
    original.ao = await originalMap(definition.occlusionTexture);
    original.emissive = await originalMap(definition.emissiveTexture);
    if (original.base && definition.alphaMode !== undefined && definition.alphaMode !== "OPAQUE") {
      const baseNames = original.base.names.map(maskKey);
      const matches = assets.filter(([name]) => {
        const stem = name.split("/").at(-1).toLowerCase().replace(/\.[^.]+$/, "");
        return /(?:^|[_ -])(?:alpha|opacity|mask)(?:[_ -]|$)/.test(stem) &&
          baseNames.includes(maskStem(stem));
      });
      const embeddedMasks = (json.images ?? []).filter(image =>
        /(?:^|[_ -])(?:alpha|opacity|mask)(?:[_ -]|$)/i.test(image.name ?? "") &&
        !/(?:^|[_ -])(?:diffuse|diff|basecolor|base_color|albedo)(?:[_ -]|$)/i.test(image.name ?? "") &&
        baseNames.includes(maskStem(image.name))
      );
      if (embeddedMasks.length === 1 || matches.length === 1) {
        try {
          const image = embeddedMasks.length === 1 ? embeddedMasks[0] : undefined;
          const blob = image ? (image.uri ? await resolve(image.uri) :
            new Blob([viewFor(image.bufferView)], { type: image.mimeType })) : matches[0][1];
          const texture = await uploadTexture(blob);
          next.textures.push(texture);
          original.alpha = { texture, names: [image?.name ?? matches[0][1].name], uv: original.base.uv };
        } catch {
          // An optional mask should not prevent the model from loading.
        }
      }
    }
  }
}

function transform({ translation = [0, 0, 0], rotation = [0, 0, 0, 1], scale = [1, 1, 1] }) {
  const [x, y, z, w] = rotation;
  const [a, b, c] = scale;
  return [
    a * (1 - 2 * (y*y + z*z)), a * 2 * (x*y + z*w), a * 2 * (x*z - y*w), 0,
    b * 2 * (x*y - z*w), b * (1 - 2 * (x*x + z*z)), b * 2 * (y*z + x*w), 0,
    c * 2 * (x*z + y*w), c * 2 * (y*z - x*w), c * (1 - 2 * (x*x + y*y)), 0,
    ...translation, 1,
  ];
}

function multiply(a, b) {
  return b.map((_, i) => {
    const row = i % 4, column = i - row;
    return a[row] * b[column] + a[row + 4] * b[column + 1]
      + a[row + 8] * b[column + 2] + a[row + 12] * b[column + 3];
  });
}

async function uploadTexture(blob, sampler = {}) {
  const image = await createImageBitmap(blob, bitmapOptions);
  const texture = gl.createTexture();
  const source = { blob, width: image.width, height: image.height };
  try {
    while (!(await resizeTexture(texture, source, image))) {}
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, sampler.minFilter ?? gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, sampler.magFilter ?? gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, sampler.wrapS ?? gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, sampler.wrapT ?? gl.REPEAT);
    textureSources.set(texture, source);
    return texture;
  } catch (error) {
    gl.deleteTexture(texture);
    throw error;
  } finally {
    image.close();
  }
}

function decodeTextureBitmap(source, size) {
  const scale = size / Math.max(source.width, source.height);
  return createImageBitmap(source.blob, {
    ...bitmapOptions,
    resizeWidth: Math.max(1, Math.round(source.width * scale)),
    resizeHeight: Math.max(1, Math.round(source.height * scale)),
    resizeQuality: "high",
  });
}

function targetTextureSize(source) {
  const longest = Math.max(source.width, source.height);
  return Math.min(longest, Number($("texture-size").value) || longest);
}

async function resizeTexture(texture, source, original) {
  const size = targetTextureSize(source);
  if (source.size === size) return true;
  if (size > gl.getParameter(gl.MAX_TEXTURE_SIZE)) {
    throw new Error("Image exceeds the GPU texture size limit.");
  }
  const image = (size === Math.max(source.width, source.height) && original)
    || await decodeTextureBitmap(source, size);
  try {
    if (targetTextureSize(source) !== size) return false;
    if (!original && !gl.isTexture(texture)) return true;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.generateMipmap(gl.TEXTURE_2D);
    source.size = size;
    return true;
  } finally {
    if (image !== original) image.close();
  }
}

async function showTexturePreview(texture, name) {
  const dialog = $("texture-preview");
  const content = $("texture-preview-content");
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  status.textContent = "Loading preview…";
  $("texture-preview-title").textContent = name;
  content.replaceChildren(status);
  dialog.showModal();
  try {
    const source = textureSources.get(texture);
    const image = await decodeTextureBitmap(source, source.size);
    try {
      if (!dialog.open || status.parentNode !== content) return;
      const preview = document.createElement("canvas");
      preview.setAttribute("role", "img");
      preview.setAttribute("aria-label", name);
      preview.width = image.width;
      preview.height = image.height;
      preview.getContext("2d").drawImage(image, 0, 0);
      status.textContent = image.width + " × " + image.height;
      content.prepend(preview);
    } finally {
      image.close();
    }
  } catch (error) {
    status.textContent = "Preview unavailable: " + error.message;
  }
}

async function refreshTextureSizes() {
  const asset = model;
  const selection = $("texture-size").value;
  const status = $("texture-size-status");
  status.textContent = "";
  if (!asset) return;
  const textures = [
    ...asset.textures,
    ...asset.materials.flatMap(material => Object.values(material.overrides).map(map => map.texture)),
  ];
  const results = await Promise.allSettled(textures.map(texture => resizeTexture(texture, textureSources.get(texture))));
  const failure = results.find(result => result.status === "rejected");
  if (failure && model === asset && $("texture-size").value === selection) {
    status.textContent = failure.reason.message;
  }
}

function dispose(asset) {
  if (!asset) return;
  asset.arrays.forEach(array => gl.deleteVertexArray(array));
  asset.buffers.forEach(buffer => gl.deleteBuffer(buffer));
  asset.textures.forEach(texture => gl.deleteTexture(texture));
  asset.materials?.forEach(material => {
    Object.values(material.overrides).forEach(map => gl.deleteTexture(map.texture));
  });
}

function showMaps() {
  const material = model.materials[$("material").selectedIndex];
  const imports = $("texture-files");
  const list = $("texture-file-list");
  imports.hidden = !material.files.size;
  list.replaceChildren();
  if (material.files.size) {
    for (const file of material.files) {
      const label = document.createElement("label");
      label.textContent = file.name;
      const select = document.createElement("select");
      select.append(new Option("Unassigned", ""), ...slots.map(([key, name]) => new Option(name, key)));
      select.value = slots.find(([key]) => material.overrides[key]?.file === file)?.[0] ?? "";
      select.onchange = async () => {
        const asset = model;
        const previous = slots.find(([key]) => material.overrides[key]?.file === file)?.[0];
        const value = select.value;
        select.disabled = true;
        if (value) await applySet([file], value, previous);
        else {
          if (previous) {
            material.versions[previous]++;
            gl.deleteTexture(material.overrides[previous].texture);
            delete material.overrides[previous];
          }
          if (asset === model && model.materials[$("material").selectedIndex] === material) {
            $("texture-status").textContent = "";
            showMaps();
          }
        }
      };
      label.append(select);
      list.append(label);
    }
  }
  $("maps").replaceChildren();
  if (!material.hasUV) {
    const note = document.createElement("p");
    note.textContent = "Some geometry in this material has no UV0 coordinates.";
    $("maps").append(note);
  }
  for (const [key, label] of slots) {
    const row = document.createElement("div");
    row.className = "map";
    const info = document.createElement("div");
    info.textContent = label;
    const filename = document.createElement("small");
    const override = material.overrides[key];
    const original = material.original[key];
    filename.textContent = override?.name ?? (original ? original.names.join(" · ") || "Unnamed model texture" : "No map");
    filename.title = filename.textContent;
    info.append(filename);
    const actions = document.createElement("div");
    actions.className = "map-actions";
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.hidden = true;
    const choose = document.createElement("button");
    choose.textContent = "Choose";
    choose.setAttribute("aria-label", "Choose " + label);
    choose.onclick = () => input.click();
    input.onchange = () => {
      const [file] = input.files;
      if (file) applySet([file], key);
    };
    for (const type of ["dragover", "drop"]) row.addEventListener(type, event => {
      event.preventDefault();
      event.stopPropagation();
      if (type === "drop" && event.dataTransfer.files.length) {
        applySet([event.dataTransfer.files[0]], key);
      }
    });
    actions.append(input, choose);
    const map = override ?? original;
    if (map) {
      const preview = document.createElement("button");
      preview.className = "preview-button";
      preview.textContent = "↗";
      preview.title = "Preview " + label;
      preview.setAttribute("aria-label", preview.title);
      preview.onclick = () => showTexturePreview(map.texture, filename.textContent);
      actions.prepend(preview);
    }
    if (override) {
      const restore = document.createElement("button");
      restore.textContent = "Clear";
      restore.setAttribute("aria-label", "Clear " + label + " override");
      restore.onclick = () => {
        material.versions[key] = (material.versions[key] ?? 0) + 1;
        gl.deleteTexture(override.texture);
        delete material.overrides[key];
        $("texture-status").textContent = "";
        showMaps();
      };
      actions.append(restore);
    }
    row.append(info, actions);
    $("maps").append(row);
  }
  if (!material.overrides.alpha && !material.original.alpha &&
      material.original.base?.names.some(name => /[-_](?:alpha|opacity|mask)(?:[_ -]|$)/i.test(name))) {
    const note = document.createElement("p");
    note.textContent = "This material names an alpha mask, but the mask is not in the model. Choose the alpha image below.";
    $("maps").append(note);
  }
}

async function applySet(files, selectedSlot, previousSlot) {
  if (!files.length || !model) return;
  const asset = model;
  const material = asset.materials[$("material").selectedIndex];
  const messages = [];
  const assignments = new Map();
  const candidates = new Map();
  let unassigned = 0;
  for (const file of files) {
    if (!selectedSlot) material.files.add(file);
    const name = file.name.replace(/\.[^.]+$/, "").toLowerCase().replace(/([a-z])([0-9])/g, "$1 $2");
    const layoutName = name.match(/(?:^|[^a-z])(orm|arm|rma|mra)(?:[^a-z]|$)/)?.[1];
    const layout = { orm: 1, arm: 1, rma: 2, mra: 3 }[layoutName] ?? 0;
    const key = selectedSlot ?? (
      /(?:^|[_ -])(?:alpha|opacity|mask)(?:$|[_ -])/.test(name) ? "alpha" :
      layout || /metal(?:lic|ness)?[_ -]?rough/.test(name) ? "packed" :
      /base[_ -]?colou?r|albedo|diffuse|color|colour|(?:^|[_ -])b$/.test(name) ? "base" :
      /normal|(?:^|[_ -])nrm(?:$|[_ -])|(?:^|[_ -])n$/.test(name) ? "normal" :
      /rough/.test(name) ? "roughness" :
      /metal/.test(name) ? "metallic" :
      /occlusion|(?:^|[_ -])ao(?:$|[_ -])/.test(name) ? "ao" :
      /emiss/.test(name) ? "emissive" : undefined
    );
    if (key) {
      if (!candidates.has(key)) candidates.set(key, []);
      candidates.get(key).push({ file, layout: key === "packed" ? layout : 0 });
    } else unassigned++;
  }
  const mixed = [...candidates.values()].some(matches => matches.length > 1);
  for (const [key, matches] of candidates) {
    if (!mixed) assignments.set(key, matches[0]);
    else unassigned += matches.length;
  }
  if (mixed) messages.push("Multiple files match the same map slot. Choose which to use under Assign imported files.");
  else if (unassigned) messages.push(unassigned + (unassigned === 1 ? " file is" : " files are") + " available under Assign imported files.");
  const applied = await Promise.all([...assignments].map(async ([key, { file, layout }]) => {
    const version = (material.versions[key] ?? 0) + 1;
    material.versions[key] = version;
    try {
      const texture = await uploadTexture(file);
      if (model !== asset || material.versions[key] !== version) {
        gl.deleteTexture(texture);
        return;
      }
      if (material.overrides[key]) gl.deleteTexture(material.overrides[key].texture);
      material.overrides[key] = { texture, name: file.name, file, layout };
      if (previousSlot && previousSlot !== key && material.overrides[previousSlot]?.file === file) {
        material.versions[previousSlot]++;
        gl.deleteTexture(material.overrides[previousSlot].texture);
        delete material.overrides[previousSlot];
      }
      return key;
    } catch {
      if (material.versions[key] === version) messages.push("Could not open " + file.name + ".");
    }
  }));
  const mask = assignments.get("alpha")?.file;
  if (mask) {
    const matches = asset.materials.filter(item => item !== material &&
      item.definition.alphaMode && item.definition.alphaMode !== "OPAQUE" && item.original.base?.names.some(
      name => maskKey(name) === maskStem(mask.name)
    ));
    await Promise.all(matches.map(async item => {
      const version = (item.versions.alpha ?? 0) + 1;
      item.versions.alpha = version;
      try {
        const texture = await uploadTexture(mask);
        if (model !== asset || item.versions.alpha !== version) {
          gl.deleteTexture(texture);
          return;
        }
        if (item.overrides.alpha) gl.deleteTexture(item.overrides.alpha.texture);
        item.overrides.alpha = { texture, name: mask.name, file: mask, layout: 0 };
      } catch {
        if (model === asset && item.versions.alpha === version) messages.push("Could not open " + mask.name + ".");
      }
    }));
  }
  if (model === asset && asset.materials[$("material").selectedIndex] === material) {
    const labels = applied.filter(Boolean).map(key => key === "packed" ? "packed PBR" : slots.find(([slot]) => slot === key)[1].toLowerCase());
    if (labels.length) messages.unshift("Applied " + new Intl.ListFormat("en").format(labels) + ".");
    $("texture-status").textContent = messages.join(" ");
    showMaps();
  }
}

function vertexSource() {
  return `#version 300 es
  layout(location=0) in vec3 position;
  layout(location=1) in vec3 normal;
  layout(location=2) in vec2 uv0;
  layout(location=3) in vec2 uv1;
  layout(location=4) in vec4 color;
  layout(location=5) in vec4 tangent;
  uniform mat4 world;
  uniform vec3 center, camera, right, up, forward;
  uniform float scale, aspect;
  out vec3 p, n;
  out vec2 uv, secondUV;
  out vec4 vertexColor, t;
  void main() {
    p = ((world * vec4(position, 1.0)).xyz - center) * scale;
    mat3 basis = mat3(world);
    n = transpose(inverse(basis)) * normal;
    t = vec4(basis * tangent.xyz, tangent.w * sign(determinant(basis)));
    uv = uv0;
    secondUV = uv1;
    vertexColor = color;
    vec3 delta = p - camera;
    float depth = -dot(delta, forward);
    gl_Position = vec4(dot(delta, right) * 2.414 / aspect, dot(delta, up) * 2.414,
      depth * 1.00002 - 0.012, depth);
  }`;
}

function fragmentSource() {
  return `#version 300 es
  precision highp float;
  in vec3 p, n;
  in vec2 uv, secondUV;
  in vec4 vertexColor, t;
  out vec4 pixel;
  uniform sampler2D baseMap, normalMap, roughnessMap, metallicMap, aoMap, emissiveMap, packedMap, alphaMap;
  uniform int channels[8], uvSet[8], alphaMode, packedLayout;
  uniform bool unlit;
  uniform vec4 baseFactor;
  uniform vec3 camera, keyLight, fillLight, skyTop, skyKey, skyRim, emissiveFactor;
  uniform float exposure, roughnessFactor, metallicFactor, normalScale, aoStrength, cutoff;
  vec2 coords(int slot) { return uvSet[slot] == 1 ? secondUV : uv; }
  vec3 linearRGB(vec3 c) {
    return mix(c / 12.92, pow((c + .055) / 1.055, vec3(2.4)), greaterThan(c, vec3(.04045)));
  }
  vec3 srgb(vec3 c) {
    return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - .055, greaterThan(c, vec3(.0031308)));
  }
  const vec3 keyDir = normalize(vec3(-.7, 1., 1.5));
  const vec3 rimDir = normalize(vec3(1., .4, .4));
  vec3 sky(vec3 d, float r) {
    vec3 c = mix(vec3(.055, .065, .09), skyTop, clamp(d.y * .6 + .45, 0., 1.));
    float power = mix(150., 2., r * r);
    c += skyKey * pow(max(0., dot(d, keyDir)), power) * mix(2., .25, r);
    c += skyRim * pow(max(0., dot(d, rimDir)), power) * mix(1.2, .2, r);
    c += vec3(.4) * pow(max(0., dot(d, normalize(vec3(.1, 1., -.8)))), mix(70., 2., r)) * mix(1., .1, r);
    return c;
  }
  vec3 light(vec3 norm, vec3 view, vec3 ray, vec3 base, float metal, float rough) {
    vec3 halfRay = normalize(view + ray);
    float nl = max(dot(norm, ray), 0.0);
    float nv = max(dot(norm, view), .001);
    float nh = max(dot(norm, halfRay), 0.0);
    float vh = max(dot(view, halfRay), 0.0);
    float a = rough * rough;
    float a2 = a * a;
    float d = nh * nh * (a2 - 1.0) + 1.0;
    float distribution = a2 / (3.14159 * d * d);
    float k = (rough + 1.0) * (rough + 1.0) / 8.0;
    float visibility = 1.0 / (4.0 * (nv * (1.0 - k) + k) * (nl * (1.0 - k) + k));
    vec3 f0 = mix(vec3(.04), base, metal);
    vec3 fresnel = f0 + (1.0 - f0) * pow(1.0 - vh, 5.0);
    return nl * ((1.0 - fresnel) * base * (1.0 - metal) / 3.14159 + distribution * visibility * fresnel);
  }
  void main() {
    vec4 base = texture(baseMap, coords(0));
    if (channels[7] >= 0) base.a *= texture(alphaMap, coords(7)).r;
    base = vec4(linearRGB(base.rgb), base.a) * baseFactor * vertexColor;
    if (alphaMode == 1 && base.a < cutoff) discard;
    vec3 norm = length(n) > .00001 ? normalize(n) : normalize(cross(dFdx(p), dFdy(p)));
    if (!gl_FrontFacing && length(n) > .00001) norm = -norm;
    if (channels[1] >= 0) {
      vec2 xy = coords(1);
      vec2 dx = dFdx(xy), dy = dFdy(xy);
      float det = dx.x * dy.y - dx.y * dy.x;
      vec3 bump = texture(normalMap, xy).xyz * 2.0 - 1.0;
      bump.xy *= normalScale;
      if (length(t.xyz) > .00001 && uvSet[1] == 0) {
        vec3 tangent = normalize(t.xyz - norm * dot(norm, t.xyz));
        norm = normalize(mat3(tangent, cross(norm, tangent) * t.w, norm) * bump);
      } else if (abs(det) > .00000001) {
        vec3 tangent = (dFdx(p) * dy.y - dFdy(p) * dx.y) / det;
        vec3 bitangent = (dFdy(p) * dx.x - dFdx(p) * dy.x) / det;
        tangent = normalize(tangent - norm * dot(norm, tangent));
        norm = normalize(mat3(tangent, cross(norm, tangent) * sign(dot(cross(norm, tangent), bitangent)), norm) * bump);
      }
    }
    vec3 packedSample = texture(packedMap, coords(6)).rgb;
    float roughSample = packedLayout == 2 ? packedSample.r : packedSample.g;
    float metalSample = packedLayout == 2 ? packedSample.g : packedLayout == 3 ? packedSample.r : packedSample.b;
    float rough = clamp((channels[2] >= 0 ? texture(roughnessMap, coords(2)).r : roughSample) * roughnessFactor, .045, 1.0);
    float metal = clamp((channels[3] >= 0 ? texture(metallicMap, coords(3)).r : metalSample) * metallicFactor, 0.0, 1.0);
    vec3 aoSample = texture(aoMap, coords(4)).rgb;
    float ao = mix(1.0, channels[4] == 2 ? aoSample.b : aoSample.r, aoStrength);
    vec3 view = normalize(camera - p);
    vec3 shaded = light(norm, view, keyDir, base.rgb, metal, rough) * keyLight
      + light(norm, view, rimDir, base.rgb, metal, rough) * fillLight;
    vec3 f0 = mix(vec3(.04), base.rgb, metal);
    vec3 fresnel = f0 + (max(vec3(1. - rough), f0) - f0) * pow(1. - max(dot(norm, view), 0.), 5.);
    shaded += (base.rgb * (1. - metal) * sky(norm, 1.) * .6 + sky(reflect(-view, norm), rough) * fresnel) * ao
      + linearRGB(texture(emissiveMap, coords(5)).rgb) * emissiveFactor;
    shaded *= exposure;
    vec3 result = unlit ? base.rgb : (shaded * (2.51 * shaded + .03)) / (shaded * (2.43 * shaded + .59) + .14);
    pixel = vec4(srgb(clamp(result, 0.0, 1.0)), alphaMode == 2 ? base.a : 1.0);
  }`;
}
