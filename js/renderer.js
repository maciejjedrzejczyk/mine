/* MINE — WebGL renderer: two passes (opaque, transparent), fog, day/night. */
window.MC = window.MC || {};
(function (MC) {
  "use strict";

  // NF-25 vertex: 12 bytes. aPos is three u16 at 1/256 of a cell, relative to the
  // 16x16x16 section the mesh belongs to (uOrg carries that origin); aUV is the
  // atlas coordinate; aL is sky and block light as raw 0..15 levels; aQ is the face
  // shade and the corner occlusion. Splitting sky from block light is what lets
  // the sun go down without taking a torch with it - uDay scales the sky half only,
  // and is 1 for now so this commit changes no pixel.
  const VS = [
    "attribute vec3 aPos; attribute vec2 aUV; attribute vec2 aL; attribute vec2 aQ;",
    "uniform mat4 uProj; uniform mat4 uView; uniform vec3 uOrg; uniform float uDay; uniform float uScale;" +
    "uniform float uFloor;",
    "varying vec2 vUV; varying float vLight; varying float vDist; varying float vAlt;",
    "void main(){ vec3 p = aPos * ((1.0/256.0) * uScale) + uOrg;",
    "  vec4 vp = uView * vec4(p, 1.0);",
    "  gl_Position = uProj * vp; vUV = aUV;",
    // MINLUM is js/mesher.js's MINLIGHT/15: the floor that keeps an unlit cell a
    // shape instead of a hole. It lives here now because the vertex carries the
    // raw levels, not a baked brightness.
    "  float l = max(aL.x * uDay, aL.y) * (1.0/15.0);",
    "  vLight = aQ.x * aQ.y * max(l, uFloor);",
    "  vDist = length(vp.xyz); vAlt = p.y; }"
  ].join("\n");

  const FS = [
    "precision mediump float;",
    "uniform sampler2D uTex; uniform vec3 uFog; uniform vec3 uLight;",
    "uniform float uAlpha; uniform float uNear; uniform float uFar; uniform float uK;",
    "uniform float uBright; uniform float uGamma;",
    "varying vec2 vUV; varying float vLight; varying float vDist; varying float vAlt;",
    "void main(){ vec4 c = texture2D(uTex, vUV);",
    "  if (c.a < 0.04) discard;",
    "  vec3 col = c.rgb * vLight * uLight;",
    // Fog is measured across fogNear..fogFar (uFar) and tuned so it is
    // essentially total at fogFar: the last meshed ring disappears into the sky
    // instead of ending in a hard silhouette. The t*t inside the exponential
    // keeps the first third of the band readable instead of slapping a wall of
    // haze on it. MC.fogFactor in util.js mirrors these four lines.
    "  float t = clamp((vDist - uNear) / (uFar - uNear), 0.0, 1.0);",
    "  float haze = mix(1.0, 0.55, clamp((vAlt - 24.0) / 24.0, 0.0, 1.0));",
    "  float f = 1.0 - exp(-uK * t * t);",
    "  float th = clamp(t / 0.6, 0.0, 1.0);",   // haze gives up before the boundary
    "  vec3 o = mix(col, uFog, f * mix(1.0, haze, 1.0 - th)) * uBright;",
    // Gamma is an exponent, not a multiplier: a player on a dim screen lifts the
    // mid tones without blowing the sky out.
    "  gl_FragColor = vec4(pow(clamp(o, 0.0, 1.0), vec3(uGamma)), c.a * uAlpha); }"
  ].join("\n");

  const LVS = "attribute vec3 aPos; attribute vec3 aColor; uniform mat4 uProj; uniform mat4 uView; uniform vec3 uOff; uniform float uSize;" +
    "varying vec3 vCol; void main(){ gl_Position = uProj * uView * vec4(aPos + uOff, 1.0); gl_PointSize = uSize; vCol = aColor; }";
  const LFS = "precision mediump float; uniform float uAlpha; varying vec3 vCol;" +
    "void main(){ gl_FragColor = vec4(vCol, uAlpha); }";

  // NF-37: the sky. The corner is clip space, so the quad covers the frame whatever
  // the camera is; the direction comes from the camera basis, which means the
  // gradient is in register with the terrain projection instead of drifting with it.
  const SVS = "attribute vec2 aCorner; uniform vec3 uRight; uniform vec3 uUp; uniform vec3 uFwd;" +
    "uniform float uTan; uniform float uAspect; varying vec3 vDir;" +
    "void main(){ vDir = uFwd + uRight * (aCorner.x * uTan * uAspect) + uUp * (aCorner.y * uTan);" +
    " gl_Position = vec4(aCorner, 0.0, 1.0); }";
  const SFS = "precision mediump float; varying vec3 vDir;" +
    "uniform vec3 uZenith; uniform vec3 uHorizon; uniform vec3 uGround;" +
    "uniform vec3 uSunDir; uniform vec3 uSunTint; uniform float uGlow;" +
    "uniform float uBright; uniform float uGamma;" +
    // NF-39: the cloud layer. The world is only 64 tall, so a layer of geometry
    // above it is not available; the clouds live on the dome instead, which is
    // where they read from anyway.
    "uniform float uCloud; uniform float uCloudT; uniform vec2 uWind; uniform float uFlash;" +
    "float h21(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }" +
    "float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);" +
    "  return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), u.x)," +
    "             mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), u.x), u.y); }" +
    "void main(){ vec3 d = normalize(vDir); float up = d.y;" +
    // Zenith to horizon is not linear: the band near the horizon is thin, so the
    // blend has to be weighted toward the zenith or the whole frame goes milky.
    "vec3 c = up >= 0.0 ? mix(uHorizon, uZenith, pow(up, 0.55))" +
    " : mix(uHorizon, uGround, pow(-up, 0.45));" +
    // The sun's glow is a wide halo plus a tight core, and it is what makes dawn
    // read as dawn without a second colour anywhere in the scene.
    "float sd = max(dot(d, uSunDir), 0.0);" +
    "c += uSunTint * (pow(sd, 64.0) * 0.85 + pow(sd, 5.0) * 0.22) * uGlow;" +
    // Two octaves is the whole trick: enough that the edge is not a straight line,
    // few enough that it does not read as television static at this resolution.
    "if (uCloud > 0.05 && d.y > 0.03) {" +
    "  vec2 cp = d.xz / d.y * 0.055 + uWind * uCloudT;" +
    "  float n = vnoise(cp) * 0.66 + vnoise(cp * 2.4) * 0.34;" +
    "  float cov = smoothstep(1.02 - uCloud, 1.10 - uCloud * 0.92, n);" +
    // A cloud is bright where the sun reaches it and grey on the side facing you,
    // which is why an overcast sky reads flat rather than lumpy.
    "  vec3 cc = mix(vec3(0.40, 0.44, 0.50), vec3(0.98, 0.97, 0.94)," +
    "                0.30 + 0.70 * max(dot(d, uSunDir), 0.0));" +
    "  c = mix(c, cc, cov * 0.92);" +
    "}" +
    // Lightning is a flat add over the whole dome: it is the one moment where the
    // sky is brighter than the sun, and it has to be, or the flash reads as a bug.
    "c += vec3(0.55, 0.62, 0.85) * uFlash;" +
    "c = pow(clamp(c * uBright, 0.0, 1.0), vec3(uGamma));" +
    "gl_FragColor = vec4(c, 1.0); }";

  // Particles get their own program because the alpha is per vertex: the line
  // program's single uAlpha is what made a whole burst fade as one (F-17).
  const PVS = "attribute vec3 aPos; attribute vec3 aCol; attribute float aA;" +
    "uniform mat4 uProj; uniform mat4 uView; varying vec3 vCol; varying float vA;" +
    "void main(){ gl_Position = uProj * uView * vec4(aPos, 1.0); vCol = aCol; vA = aA; }";
  const PFS = "precision mediump float; varying vec3 vCol; varying float vA;" +
    "void main(){ gl_FragColor = vec4(vCol, vA); }";

  // NF-43: creatures. A model is a list of boxes and the boxes move by matrix, so
  // one animal is one draw call and the CPU never touches a vertex. The part index
  // is a float attribute because WebGL1 has no integer attributes; a vertex shader
  // is allowed to index a uniform array with it (a fragment shader is not).
  const CVS = [
    "attribute vec3 aPos; attribute vec2 aUV; attribute float aSh; attribute float aPart;",
    "uniform mat4 uProj; uniform mat4 uView; uniform mat4 uModel;",
    "uniform mat4 uPart[" + (MC.MODEL_PART_MAX || 12) + "];",
    "uniform float uDay; uniform float uSky; uniform float uBlk; uniform float uFloor;",
    "varying vec2 vUV; varying float vLight; varying float vDist; varying float vAlt;",
    "void main(){ mat4 pm = uPart[int(aPart)]; vec4 wp = uModel * pm * vec4(aPos, 1.0);",
    "  vec4 vp = uView * wp; gl_Position = uProj * vp; vUV = aUV;",
    // The animal is lit by the cell it stands in, the same two fields a vertex
    // carries: the sky half goes down at night, a torch half does not.
    "  float l = max(uSky * uDay, uBlk) * (1.0/15.0);",
    "  vLight = aSh * max(l, uFloor); vDist = length(vp.xyz); vAlt = wp.y; }"
  ].join("\n");
  const CFS = [
    "precision mediump float;",
    "uniform sampler2D uTex; uniform vec3 uFog; uniform vec3 uLight;",
    "uniform float uNear; uniform float uFar; uniform float uK;",
    "uniform float uBright; uniform float uGamma; uniform float uFlash;",
    "varying vec2 vUV; varying float vLight; varying float vDist; varying float vAlt;",
    "void main(){ vec4 c = texture2D(uTex, vUV);",
    "  if (c.a < 0.04) discard;",
    "  vec3 col = c.rgb * vLight * uLight;",
    // A hurt animal is a red wash over the coat, not a red coat: the shape and the
    // shading stay readable, which is what makes a flash legible at a glance.
    "  col = mix(col, vec3(0.86, 0.22, 0.18), uFlash);",
    // Same fog profile as the terrain (js/util.js MC.fogFactor), or an animal at
    // the edge of the view would float out of the haze instead of sinking into it.
    "  float t = clamp((vDist - uNear) / (uFar - uNear), 0.0, 1.0);",
    "  float haze = mix(1.0, 0.55, clamp((vAlt - 24.0) / 24.0, 0.0, 1.0));",
    "  float f = 1.0 - exp(-uK * t * t);",
    "  float th = clamp(t / 0.6, 0.0, 1.0);",
    "  vec3 o = mix(col, uFog, f * mix(1.0, haze, 1.0 - th)) * uBright;",
    "  gl_FragColor = vec4(pow(clamp(o, 0.0, 1.0), vec3(uGamma)), 1.0); }"
  ].join("\n");

  function sh(gl, type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }
  function prog(gl, vs, fs) {
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl, gl.VERTEX_SHADER, vs));
    gl.attachShader(p, sh(gl, gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    return p;
  }

  function Renderer(canvas, opts) {
    const opt = opts || {};
    // MSAA is decided here and nowhere else: WebGL1 cannot change it on an existing
    // context and cannot ask for a specific sample count, so the setting is on/off
    // and a change only takes effect the next time the page loads.
    const gl = this.gl = canvas.getContext("webgl",
      { antialias: opt.antialias !== false, alpha: false });
    if (!gl) throw new Error("WebGL unavailable");
    this.canvas = canvas;
    this.prog = prog(gl, VS, FS);
    this.aPos = gl.getAttribLocation(this.prog, "aPos");
    this.aUV = gl.getAttribLocation(this.prog, "aUV");
    this.aL = gl.getAttribLocation(this.prog, "aL");
    this.aQ = gl.getAttribLocation(this.prog, "aQ");
    this.u = {};
    ["uProj", "uView", "uTex", "uFog", "uLight", "uAlpha", "uNear", "uFar", "uK",
     "uOrg", "uDay", "uScale", "uFloor", "uBright", "uGamma"].forEach(n => this.u[n] = gl.getUniformLocation(this.prog, n));
    this.lprog = prog(gl, LVS, LFS);
    this.laPos = gl.getAttribLocation(this.lprog, "aPos");
    this.laColor = gl.getAttribLocation(this.lprog, "aColor");
    this.lu = {};
    ["uProj", "uView", "uOff", "uAlpha", "uSize"].forEach(n => this.lu[n] = gl.getUniformLocation(this.lprog, n));

    // NF-37: the sky dome. One fullscreen quad, drawn before anything else with no
    // depth, coloured from the view direction - so the horizon band is where the
    // horizon is, and the fog colour can match it exactly.
    this.sprog = prog(gl, SVS, SFS);
    this.saCorner = gl.getAttribLocation(this.sprog, "aCorner");
    this.su = {};
    ["uRight", "uUp", "uFwd", "uTan", "uAspect", "uZenith", "uHorizon", "uGround",
     "uSunDir", "uSunTint", "uGlow", "uCloud", "uCloudT", "uWind", "uFlash",
     "uBright", "uGamma"].forEach(n => this.su[n] = gl.getUniformLocation(this.sprog, n));
    this.skyVBO = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.skyVBO);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    this.uint32 = !!gl.getExtension("OES_element_index_uint");
    this.idxt = this.uint32 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
    this._planes = new Float32Array(24);
    this._vp = new Float32Array(16);

    // NF-27: attribute state. Every chunk draw used to disable every attribute slot
    // and re-point three of it - about 22 GL calls per mesh, ~13 000 per frame at
    // render distance 8 - for state that only changes when the buffer does.
    // The obvious fix, one vertex array object per mesh, is off by default here, and
    // the reason is a hole in the world rather than a missing optimisation. On the
    // WebGL1 + SwiftShader stack the headless harness runs on, a VAO built around a
    // chunk mesh captured the three attribute pointers but not the element buffer
    // (gl.getParameter(ELEMENT_ARRAY_BUFFER_BINDING) inside the VAO returned something
    // that was not that mesh's index buffer, for all 92 of them), and the draw then
    // failed with GL_INVALID_OPERATION - "Vertex buffer is not big enough for the draw
    // call" - so whole bucket draws silently disappeared: a frame taken inside a sealed
    // stone box came back 42% sky. Rebinding the element buffer inside the VAO did not
    // fix it. The layout tracker below gets most of the same win (10 attribute calls
    // per frame instead of ~22 per chunk) with state that can be verified, so it is the
    // default. Set USE_VAO to re-enable the VAO path where real hardware can check it.
    const USE_VAO = false;
    const vaoExt = gl.getExtension("OES_vertex_array_object");
    this.vao = !USE_VAO ? null
      : gl.createVertexArray
      ? { create: () => gl.createVertexArray(), bind: b => gl.bindVertexArray(b), del: b => gl.deleteVertexArray(b) }
      : vaoExt
        ? { create: () => vaoExt.createVertexArrayOES(), bind: b => vaoExt.bindVertexArrayOES(b), del: b => vaoExt.deleteVertexArrayOES(b) }
        : null;
    // Which attribute layout the enabled arrays currently hold, and over which
    // buffer. null means "unknown": the next draw has to point them.
    this._layout = null; this._layoutVBO = null;
    // NF-27: counters for the allocation-diet gate (MC.game.renderStats()).
    // NF-23 adds tris (cumulative triangles drawn, so a bench run reports a total)
    // and bufBytes (vertex + index bytes currently held on the GPU: ~200 chunks at
    // r8 is tens of megabytes and it is the number that grows without bound if free()
    // ever misses a chunk).
    this.stats = { draws: 0,       // chunk-mesh draws: the per-chunk path
                   otherDraws: 0,  // sky, wireframe, ghost, crack, particles
                   creatureDraws: 0,  // one per animal: counted apart because the
                                      // herd is alive and its population is not a
                                      // property of the terrain route
                   itemDraws: 0,      // one per item on the ground (NF-55), same reason
                   attribBinds: 0, vaoBinds: 0, uploads: 0,
                   tris: 0, bufBytes: 0,
                   sectionsSeen: 0, sectionsOut: 0, sectionsEmpty: 0,
                   sectionsCulled: 0 };   // NF-26
    // NF-26: skip a 16x16x16 section whose six faces are all backed by opaque
    // cells. The gate (test/cull.html) turns it off to prove the picture is the
    // same either way, so it has to be a switch, not a constant.
    this.cullSections = true;
    this._order = [];                       // back-to-front draw list, reused
    this._byDist = (a, b) => b.d - a.d;     // its comparator, allocated once
    this._right = [0, 0, 0]; this._up = [0, 0, 0];   // particle billboard axes
    this._skyProj = new Float32Array(16);
    this._discBuf = new Float32Array(16 * 3 * 3);
    this._discPair = [null, null];
    this._one3 = new Float32Array(3);

    // selection wireframe
    const e = [], s = 1.002, o = -0.001;
    const C = [[o, o, o], [s, o, o], [s, o, s], [o, o, s], [o, s, o], [s, s, o], [s, s, s], [o, s, s]];
    const E = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
    for (const [a, b] of E) e.push(...C[a], ...C[b]);
    this.lineVBO = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineVBO);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(e), gl.STATIC_DRAW);
    this.lineCount = 24;

    // NF-07: the wireframe around the block you are aiming at used to be one cube,
    // which for a torch or a half slab outlined a lot of air. When the target has a
    // shape this buffer holds the edges of its boxes instead, in the same cell-local
    // space as the cube, so the same offset draws it. Rebuilt whenever the target is
    // shaped (a handful of boxes - the crack cube below is rebuilt every frame too).
    this.selVBO = gl.createBuffer();
    this._selBuf = new Float32Array(8 * 12 * 2 * 3);
    this.selCount = 0;

    // sky: fixed star field + billboarded sun/moon discs, all on a sphere of
    // MC.SKY_R around the eye. The stars are stored as directions and turned into
    // camera-facing quads each frame: gl_PointSize is clamped to 1 by a lot of
    // drivers (and POINTS with a count over 1 do not rasterize at all in the
    // software GL the tests run on), so point sprites were invisible in practice.
    const sr = MC.rng(20240717), sd = [];
    for (let i = 0; i < 260; i++) {
      const a = sr() * Math.PI * 2, y = 0.06 + sr() * 0.92, r = Math.sqrt(1 - y * y);
      sd.push(Math.cos(a) * r, y * r, Math.sin(a) * r);
    }
    this.starDirs = sd;
    this.starCount = sd.length / 3;
    this.starVBO = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.starVBO);
    gl.bufferData(gl.ARRAY_BUFFER, this.starCount * 6 * 3 * 4, gl.DYNAMIC_DRAW);
    this._starBuf = new Float32Array(this.starCount * 6 * 3);
    this.discVBO = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.discVBO);
    gl.bufferData(gl.ARRAY_BUFFER, 16 * 3 * 3 * 4, gl.DYNAMIC_DRAW);

    // Break progress: a cube a hair larger than the block, skinned with the crack
    // stage tiles and drawn with the terrain program (Stage 5). Same 12-byte vertex
    // layout as the chunk meshes, so useMeshLayout works on it unchanged.
    this.CRACK_MAX = 4;
    this._crackOrg = new Float32Array(3);
    this.crackVBO = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.crackVBO);
    gl.bufferData(gl.ARRAY_BUFFER, this.CRACK_MAX * 24 * 12, gl.DYNAMIC_DRAW);
    this.crackIBO = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.crackIBO);
    const ci = this.uint32 ? new Uint32Array(this.CRACK_MAX * 36) : new Uint16Array(this.CRACK_MAX * 36);
    for (let c = 0; c < this.CRACK_MAX; c++) {
      for (let f = 0; f < 6; f++) {
        const b = c * 24 + f * 4, o = c * 36 + f * 6;
        ci[o] = b; ci[o + 1] = b + 1; ci[o + 2] = b + 2;
        ci[o + 3] = b; ci[o + 4] = b + 2; ci[o + 5] = b + 3;
      }
    }
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, ci, gl.STATIC_DRAW);
    // NF-27 note: the crack cube and the particle quad deliberately do NOT get a
    // vertex array. They are one draw each per frame, so a VAO would save at most
    // ~22 GL calls a frame - and on the software GL the test harness runs on, a VAO
    // built here captured the attributes but not the element buffer, which made the
    // crack overlay invisible (and would have made particles silently wrong). The
    // per-chunk VAOs in upload() are where the ~13k calls a frame actually are, and
    // those work; these two keep explicit pointers.
    this._crackCount = 0;
    this._breakCount = 0;
    this._breakSize = 1;
    this._breakAlpha = 0;

    // flat per-vertex colour for lprog passes that don't use the interleaved
    // particle buffer (stars, sun/moon discs, wireframe, break overlay).
    // Sized for the biggest flat draw (260 stars as 6-vertex quads): some GL
    // stacks validate the buffer against the whole draw, so 3 floats is not
    // enough in practice.
    this.flatVBO = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.flatVBO);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(260 * 6 * 3), gl.DYNAMIC_DRAW);

    // Stage 3: particles, as camera-facing quads with a per-vertex alpha.
    // Interleaved: x,y,z,r,g,b,a (7 floats/vertex), 6 vertices/particle.
    this.pprog = prog(gl, PVS, PFS);
    this.paPos = gl.getAttribLocation(this.pprog, "aPos");
    this.paCol = gl.getAttribLocation(this.pprog, "aCol");
    this.paA = gl.getAttribLocation(this.pprog, "aA");
    this.pu = {};
    ["uProj", "uView"].forEach(n => this.pu[n] = gl.getUniformLocation(this.pprog, n));

    // NF-43: the creature program. One VBO and one IBO per model type, built on
    // first use; the matrices are per animal and per part.
    this.cprog = prog(gl, CVS, CFS);
    this.caPos = gl.getAttribLocation(this.cprog, "aPos");
    this.caUV = gl.getAttribLocation(this.cprog, "aUV");
    this.caSh = gl.getAttribLocation(this.cprog, "aSh");
    this.caPart = gl.getAttribLocation(this.cprog, "aPart");
    this.cu = {};
    ["uProj", "uView", "uModel", "uPart", "uTex", "uFog", "uLight", "uNear", "uFar", "uK",
     "uBright", "uGamma", "uDay", "uSky", "uBlk", "uFloor", "uFlash"].forEach(
      n => this.cu[n] = gl.getUniformLocation(this.cprog, n));
    this.cmodels = {};
    this.ctex = null;
    this._partMat = new Float32Array(16 * (MC.MODEL_PART_MAX || 12));
    // An item cube is one part, so its part matrix is the identity and there is
    // exactly one of these to ever upload (js/models.js MC.itemMesh).
    this._itemPart = new Float32Array(16 * (MC.MODEL_PART_MAX || 12));
    for (let i = 0; i < this._itemPart.length; i += 16) MC.mat4Identity(this._itemPart, i);
    this._modelMat = new Float32Array(16);
    this.creatureCount = 0;
    this.particleVBO = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.particleVBO);
    // Sized for MC.PARTICLE_MAX, the highest cap a preset can ask for: the cap itself
    // is a live setting and the buffer is not reallocated when it changes.
    gl.bufferData(gl.ARRAY_BUFFER, MC.PARTICLE_MAX * 6 * MC.PARTICLE_FLOATS * 4, gl.DYNAMIC_DRAW);
    this._pBuf = new Float32Array(MC.PARTICLE_MAX * 6 * MC.PARTICLE_FLOATS);
    this._particles = null;
    this.particleCount = 0;
    this.maxVA = gl.getParameter(gl.MAX_VERTEX_ATTRIBS);
  }

  // Attribute arrays are global state (per location, not per program) and the
  // GL validates every ENABLED array at draw time - including ones the current
  // program doesn't use. So each pass configures the full set: disable all,
  // then enable + point only what it draws. Buffers must be bound BEFORE
  // vertexAttribPointer (the pointer attaches to the currently bound buffer).
  function resetAttribs(self) {
    const gl = self.gl;
    for (let i = 0; i < self.maxVA; i++) gl.disableVertexAttribArray(i);
    self._layout = null; self._layoutVBO = null;    // nothing is pointed any more
  }

  // The terrain vertex layout: 12 bytes, four attributes. js/mesher.js putVertex
  // writes the same layout, byte for byte - offsets 0 (3 x u16), 6 (2 x u8),
  // 8 (2 x u8 light levels) and 10 (2 x u8 shade/occlusion).
  const VSTRIDE = 12;
  function pointMesh(self) {
    const gl = self.gl;
    gl.enableVertexAttribArray(self.aPos);
    gl.vertexAttribPointer(self.aPos, 3, gl.UNSIGNED_SHORT, false, VSTRIDE, 0);
    gl.enableVertexAttribArray(self.aUV);
    gl.vertexAttribPointer(self.aUV, 2, gl.UNSIGNED_BYTE, true, VSTRIDE, 6);
    gl.enableVertexAttribArray(self.aL);
    gl.vertexAttribPointer(self.aL, 2, gl.UNSIGNED_BYTE, false, VSTRIDE, 8);
    gl.enableVertexAttribArray(self.aQ);
    gl.vertexAttribPointer(self.aQ, 2, gl.UNSIGNED_BYTE, true, VSTRIDE, 10);
  }

  // Bind a flat rgb colour to lprog's aColor attribute (the lprog shader has
  // no uColor uniform; colour comes per-vertex since Stage 3). n is how many
  // vertices the draw covers: the GL reads a colour per vertex, so a draw of
  // 1560 star corners needs the colour written 1560 times, not once.
  Renderer.prototype.flatColor = function (r, g, b, n) {
    const gl = this.gl;
    n = n || 1;
    if (n === 1) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.flatVBO);
      const one = this._one3; one[0] = r; one[1] = g; one[2] = b;
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, one);
    } else {
      if (!this._flatBuf || this._flatBufN < n) {
        this._flatBufN = n;
        this._flatBuf = new Float32Array(n * 3);
      }
      const a = this._flatBuf;
      for (let i = 0; i < n; i++) { a[i * 3] = r; a[i * 3 + 1] = g; a[i * 3 + 2] = b; }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.flatVBO);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, a.subarray(0, n * 3));
    }
    gl.enableVertexAttribArray(this.laColor);
    gl.vertexAttribPointer(this.laColor, 3, gl.FLOAT, false, 0, 0);
  };

  // NF-43: upload a model's triangles once and keep them. A model is at most
  // 12 boxes = 288 vertices, so this is a rounding error of a buffer.
  Renderer.prototype.modelMesh = function (type) {
    const gl = this.gl;
    if (this.cmodels[type]) return this.cmodels[type];
    const m = MC.modelMesh(type);
    if (!m) return null;
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, m.v, gl.STATIC_DRAW);
    const ibo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, m.i, gl.STATIC_DRAW);
    const rec = { vbo: vbo, ibo: ibo, m: m.m, verts: m.n };
    this.cmodels[type] = rec;
    return rec;
  };

  // The state both creature-ish passes need: the creature program, one texture, the
  // camera, the fog and the daylight. Pulled out because an item on the ground has
  // to be lit and hazed exactly the way an animal is — same program, same uniforms
  // — and two copies of that list is how one of them ends up with a different fog.
  function creatureState(self, cam, env, tex) {
    const gl = self.gl;
    gl.useProgram(self.cprog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(self.cu.uTex, 0);
    gl.uniformMatrix4fv(self.cu.uProj, false, cam.proj);
    gl.uniformMatrix4fv(self.cu.uView, false, cam.view);
    gl.uniform3fv(self.cu.uFog, env.fogSky || env.horizon || env.sky);
    gl.uniform3fv(self.cu.uLight, env.light);
    gl.uniform1f(self.cu.uNear, env.fogNear);
    gl.uniform1f(self.cu.uFar, env.fogFar);
    gl.uniform1f(self.cu.uK, MC.FOG_K);
    gl.uniform1f(self.cu.uBright, env.bright === undefined ? 1 : env.bright);
    gl.uniform1f(self.cu.uGamma, env.gamma === undefined ? 1 : env.gamma);
    gl.uniform1f(self.cu.uDay, env.dayLight === undefined ? 1 : env.dayLight);
    gl.uniform1f(self.cu.uFloor, env.floor === undefined ? 0.26667 : env.floor);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  // The four attribute pointers of the creature layout, re-pointed at one buffer.
  function creatureAttribs(self, rec) {
    const gl = self.gl, st = MC.MODEL_VSTRIDE * 4;
    resetAttribs(self);
    gl.bindBuffer(gl.ARRAY_BUFFER, rec.vbo);
    gl.enableVertexAttribArray(self.caPos);
    gl.vertexAttribPointer(self.caPos, 3, gl.FLOAT, false, st, 0);
    gl.enableVertexAttribArray(self.caUV);
    gl.vertexAttribPointer(self.caUV, 2, gl.FLOAT, false, st, 12);
    gl.enableVertexAttribArray(self.caSh);
    gl.vertexAttribPointer(self.caSh, 1, gl.FLOAT, false, st, 20);
    gl.enableVertexAttribArray(self.caPart);
    gl.vertexAttribPointer(self.caPart, 1, gl.FLOAT, false, st, 24);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, rec.ibo);
  }

  // One call per animal. The spec's budget is "model types plus visible
  // entities", and that is what this does: the buffers are re-pointed only when
  // the model type changes, so a flock of one species is N draws, not 4N.
  Renderer.prototype.creatures = function (list, cam, env, world) {
    const gl = this.gl;
    this.creatureCount = 0;
    if (!list || !list.length || !MC.modelMesh) return;
    if (!this.ctex) {
      this.ctex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.ctex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, MC.textures.creatureCanvas());
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.stats.uploads++;
    }
    creatureState(this, cam, env, this.ctex);
    let last = null;
    for (const e of list) {
      const type = MC.modelFor(e.type);
      const rec = type && this.modelMesh(type);
      if (!rec) continue;
      if (rec !== last) { creatureAttribs(this, rec); last = rec; }
      MC.modelAnim(type, e, this._partMat);
      MC.modelMatrix(e, this._modelMat);
      gl.uniformMatrix4fv(this.cu.uModel, false, this._modelMat);
      gl.uniformMatrix4fv(this.cu.uPart, false, this._partMat);
      // The light of the cell the head is in, not the feet: an animal standing
      // half in a doorway should not be half black, and the head is what you look at.
      const p = e.body.pos, lx = Math.floor(p[0]), ly = Math.floor(p[1] + e.body.height * 0.6), lz = Math.floor(p[2]);
      // Raw 0..15, like the terrain's light attribute: the shader does the /15.
      gl.uniform1f(this.cu.uSky, MC.Light.skyAt(world, lx, ly, lz));
      gl.uniform1f(this.cu.uBlk, MC.Light.blockAt(world, lx, ly, lz));
      // anim.hurt counts down from 1, which is exactly the mix factor.
      gl.uniform1f(this.cu.uFlash, e.anim && e.anim.hurt ? MC.clamp(e.anim.hurt, 0, 1) : 0);
      this.stats.creatureDraws++;
      gl.drawElements(gl.TRIANGLES, rec.m, gl.UNSIGNED_SHORT, 0);
      this.creatureCount++;
    }
    // The layout tracker has to forget what it was pointing at, or the next
    // terrain pass would keep the animal's pointers and read a chunk mesh as a
    // sheep.
    this._layout = null; this._layoutVBO = null;
  };

  // NF-55: an item cube, uploaded once per block type. Kept apart from the animal
  // meshes because the key is a block id, not a model name.
  Renderer.prototype.itemMesh = function (id) {
    if (this.imodels === undefined) this.imodels = {};
    if (this.imodels[id]) return this.imodels[id];
    const m = MC.itemMesh(id);
    if (!m) return null;
    const gl = this.gl, vbo = gl.createBuffer(), ibo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, m.v, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, m.i, gl.STATIC_DRAW);
    const rec = { vbo: vbo, ibo: ibo, m: m.m, verts: m.n };
    this.imodels[id] = rec;
    return rec;
  };

  // One call per item on the ground, and the buffers are re-pointed only when the
  // block type changes: a stack of six cobblestone drops is six draws of one buffer.
  // The terrain atlas is the texture here, which is the whole point — the cube wears
  // the tiles of the block it came out of, so a dropped plank and a dropped stone
  // are different without a single extra byte of art.
  Renderer.prototype.items = function (list, cam, env, world) {
    this.itemCount = drawItemCubes(this, list, cam, env, world, true);
  };

  // NF-35: falling sand and gravel. The same cube and the same lighting as a drop,
  // scaled to a whole block by the view record (MC.itemMatrix reads e.scale). Kept
  // out of the drop counters: those are what the item gates assert on.
  Renderer.prototype.fallingBlocks = function (list, cam, env, world) {
    this.fallCount = drawItemCubes(this, list, cam, env, world, false);
  };

  function drawItemCubes(self, list, cam, env, world, counted) {
    const gl = self.gl;
    if (!list || !list.length || !MC.itemMesh || !self.tex) return 0;
    creatureState(self, cam, env, self.tex);
    gl.uniformMatrix4fv(self.cu.uPart, false, self._itemPart);
    gl.uniform1f(self.cu.uFlash, 0);
    let last = null, drawn = 0;
    for (const e of list) {
      if (!e.item) continue;
      const rec = self.itemMesh(e.item.id);
      if (!rec) continue;
      if (rec !== last) { creatureAttribs(self, rec); last = rec; }
      MC.itemMatrix(e, self._modelMat);
      gl.uniformMatrix4fv(self.cu.uModel, false, self._modelMat);
      // Lit by the cell it sits in, at the same height the animal pass samples: a
      // drop in a unlit corridor is a dark cube, and a drop in sunlight is not.
      const p = e.body.pos, lx = Math.floor(p[0]), ly = Math.floor(p[1] + e.body.height * 0.6), lz = Math.floor(p[2]);
      gl.uniform1f(self.cu.uSky, MC.Light.skyAt(world, lx, ly, lz));
      gl.uniform1f(self.cu.uBlk, MC.Light.blockAt(world, lx, ly, lz));
      if (counted) self.stats.itemDraws++;
      gl.drawElements(gl.TRIANGLES, rec.m, gl.UNSIGNED_SHORT, 0);
      drawn++;
    }
    self._layout = null; self._layoutVBO = null;
    return drawn;
  }

  // sun / moon / stars, drawn before the terrain with depth writes off
  // NF-37: the dome. Drawn first, with no depth test at all, so the terrain simply
  // paints over it and the sky never has to be sized to the fog or the far plane.
  Renderer.prototype.skyGradient = function (cam, env) {
    const gl = this.gl;
    const m = cam.view, p = cam.proj;
    // The view matrix's rotation rows are the camera axes in world space, and the
    // projection carries tan(fov/2) and the aspect. Reading them back rather than
    // taking angles means a page that builds its own camera gets a sky that matches
    // its own projection.
    const right = [m[0], m[4], m[8]], up = [m[1], m[5], m[9]], fwd = [-m[2], -m[6], -m[10]];
    const tan = 1 / (p[5] || 1), aspect = (p[5] || 1) / (p[0] || 1);
    if (this._layout !== "sky") resetAttribs(this);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.useProgram(this.sprog);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.skyVBO);
    gl.enableVertexAttribArray(this.saCorner);
    gl.vertexAttribPointer(this.saCorner, 2, gl.FLOAT, false, 0, 0);
    gl.uniform3fv(this.su.uRight, right);
    gl.uniform3fv(this.su.uUp, up);
    gl.uniform3fv(this.su.uFwd, fwd);
    gl.uniform1f(this.su.uTan, tan);
    gl.uniform1f(this.su.uAspect, aspect);
    gl.uniform3fv(this.su.uZenith, env.zenith);
    gl.uniform3fv(this.su.uHorizon, env.horizon);
    gl.uniform3fv(this.su.uGround, env.ground);
    gl.uniform3fv(this.su.uSunDir, env.sunDir);
    gl.uniform3fv(this.su.uSunTint, env.sunTint);
    gl.uniform1f(this.su.uGlow, env.glow);
    gl.uniform1f(this.su.uCloud, env.cloud || 0);
    gl.uniform1f(this.su.uCloudT, env.cloudT || 0);
    gl.uniform2f(this.su.uWind, env.windX || 0, env.windZ || 0);
    gl.uniform1f(this.su.uFlash, env.flash || 0);
    // The dome goes through the same eye as the terrain, so it has to be given the
    // same numbers: an unset uniform reads 0, and a sky multiplied by 0 is night.
    gl.uniform1f(this.su.uBright, env.bright === undefined ? 1 : env.bright);
    gl.uniform1f(this.su.uGamma, env.gamma === undefined ? 1 : env.gamma);
    this.stats.otherDraws++;
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    this._layout = "sky"; this._layoutVBO = this.skyVBO;
  };

  Renderer.prototype.sky = function (cam, env) {
    const gl = this.gl;
    // Two things used to make the night sky empty at the default render distance.
    // The rig sat at world coordinates, so the player walked away from it, and it
    // was drawn through the terrain projection, whose far plane is 125 at night -
    // inside the 205 the stars sit at. So: rebuild the projection for the sky pass
    // (same fov and aspect, a far plane past the rig) and drop the translation from
    // the view matrix, which draws the whole rig in eye space: it follows the player
    // by construction, and the vertex coordinates stay under 205 however far the
    // player has walked - at a thousand blocks out, eye-relative world coordinates
    // lose the sub-block offsets that make a star or a disc in the first place.
    const f = cam.proj[5] || 1, aspect = f / (cam.proj[0] || 1);
    const skyProj = MC.mat.perspectiveInto(this._skyProj, 2 * Math.atan(1 / f), aspect, 1, MC.SKY_R * 3);
    const skyView = this._skyView || (this._skyView = new Float32Array(16));
    for (let i = 0; i < 16; i++) skyView[i] = cam.view[i];
    skyView[12] = skyView[13] = skyView[14] = 0; skyView[15] = 1;
    gl.useProgram(this.lprog);
    gl.uniformMatrix4fv(this.lu.uProj, false, skyProj);
    gl.uniformMatrix4fv(this.lu.uView, false, skyView);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.DEPTH_TEST);      // nothing to occlude: this runs straight after the clear
    gl.depthMask(false);

    if (env.star > 0.02) {
      // one camera-facing quad per star, half a pixel wide at the sky radius
      this.useLineLayout(this.starVBO);
      const half = MC.SKY_R * 0.0018;        // ~2 px at a 700 px viewport
      const rx = cam.view[0], ry = cam.view[4], rz = cam.view[8];
      const ux = cam.view[1], uy = cam.view[5], uz = cam.view[9];
      const sv = this._starBuf, sd = this.starDirs;
      for (let i = 0; i < this.starCount; i++) {
        const cx = sd[i * 3] * MC.SKY_R, cy = sd[i * 3 + 1] * MC.SKY_R, cz = sd[i * 3 + 2] * MC.SKY_R;
        const ax = rx * half, ay = ry * half, az = rz * half;
        const bx = ux * half, by = uy * half, bz = uz * half;
        let o = i * 18;
        // two triangles: (-r-u)(+r-u)(+r+u) and (-r-u)(+r+u)(-r+u)
        sv[o] = cx - ax - bx; sv[o + 1] = cy - ay - by; sv[o + 2] = cz - az - bz; o += 3;
        sv[o] = cx + ax - bx; sv[o + 1] = cy + ay - by; sv[o + 2] = cz + az - bz; o += 3;
        sv[o] = cx + ax + bx; sv[o + 1] = cy + ay + by; sv[o + 2] = cz + az + bz; o += 3;
        sv[o] = cx - ax - bx; sv[o + 1] = cy - ay - by; sv[o + 2] = cz - az - bz; o += 3;
        sv[o] = cx + ax + bx; sv[o + 1] = cy + ay + by; sv[o + 2] = cz + az + bz; o += 3;
        sv[o] = cx - ax + bx; sv[o + 1] = cy - ay + by; sv[o + 2] = cz - az + bz;
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.starVBO);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, sv);
      this.flatColor(0.92, 0.95, 1.0, this.starCount * 6);
      gl.uniform1f(this.lu.uAlpha, env.star);
      gl.uniform3f(this.lu.uOff, 0, 0, 0);   // the quads already carry the sky radius
      this.stats.otherDraws++;
      gl.drawArrays(gl.TRIANGLES, 0, this.starCount * 6);
    }

    // billboard axes = first two rows of the view matrix (camera basis in world space)
    const rx = cam.view[0], ry = cam.view[4], rz = cam.view[8];
    const ux = cam.view[1], uy = cam.view[5], uz = cam.view[9];
    // a 16-gon fan, not a quad: a flat-coloured square reads as a square once it
    // is a few tens of pixels wide, and the line program has no UV to round it off
    const SEG = 16;
    const arr = this._discBuf;
    const pair = this._discPair; pair[0] = env.sunPos; pair[1] = env.moonPos;
    for (let q = 0; q < 2; q++) {
      const d = pair[q];
      if (!d || d.a <= 0.02) continue;
      let k = 0;
      for (let i = 0; i < SEG; i++) {
        const a1 = i / SEG * Math.PI * 2, a2 = (i + 1) / SEG * Math.PI * 2;
        const c1 = Math.cos(a1) * d.size, s1 = Math.sin(a1) * d.size;
        const c2 = Math.cos(a2) * d.size, s2 = Math.sin(a2) * d.size;
        // a fan: centre, rim(i), rim(i+1). Written straight in - the old version
        // built a three-point array per segment and destructured it, ~96 arrays a
        // frame for the sun and the moon.
        arr[k] = 0; arr[k + 1] = 0; arr[k + 2] = 0; k += 3;
        arr[k] = rx * c1 + ux * s1; arr[k + 1] = ry * c1 + uy * s1; arr[k + 2] = rz * c1 + uz * s1; k += 3;
        arr[k] = rx * c2 + ux * s2; arr[k + 1] = ry * c2 + uy * s2; arr[k + 2] = rz * c2 + uz * s2; k += 3;
      }
      this.useLineLayout(this.discVBO);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, arr);
      this.flatColor(d.color[0], d.color[1], d.color[2], SEG * 3);
      gl.uniform1f(this.lu.uAlpha, d.a);
      gl.uniform1f(this.lu.uSize, 1);
      // eye space now: d.pos is a direction * MC.SKY_R, and the view matrix has no
      // translation, so this hangs the disc off the eye at any player position.
      // (The vertices are only the billboard corners, so uOff alone has to carry
      // the distance: using the eye alone drops the disc on the near plane.)
      gl.uniform3fv(this.lu.uOff, d.pos);
      this.stats.otherDraws++;
      gl.drawArrays(gl.TRIANGLES, 0, SEG * 3);
    }
    gl.depthMask(true);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.useProgram(this.prog);
    // NF-27: no bindAttribs here. Every terrain draw sets up its own attribute
    // state (a VAO bind, or useMeshLayout on the fallback), so pointing them once
    // more after the sky pass bought nothing but 22 GL calls.
  };

  // A chunk is four 16-tall sections (H = 64). Each one gets its own buffers, so a
  // section that is pure air costs nothing, and NF-26 can cull or skip them one at
  // a time. The mesher hands back one merged stream per bucket plus the range each
  // section occupies in it, so a section's vertices are uploaded as a view and its
  // indices are rebased to start at zero.
  const NSEC = (MC.DIMS.H / 16) | 0;
  const SEC_H = 16;

  // Is the eye inside this section? Kept for the gates and the debug overlay: the
  // flood fill below already marks the camera's own section reachable, which is
  // the same rule arrived at the other way.
  function insideSection(rec, c, px, py, pz) {
    const D = MC.DIMS, x0 = c.cx * D.CS, z0 = c.cz * D.CS;
    return px >= x0 && px < x0 + D.CS && pz >= z0 && pz < z0 + D.CS &&
           py >= rec.y0 && py < rec.y0 + SEC_H;
  }

  // Node keys for the flood fill: a section is (chunk, index), and the chunk half
  // of the key is offset so negative chunk coordinates stay positive.
  function nodeKey(cx, cz, s) { return ((cx + 2048) * 4096 + (cz + 2048)) * NSEC + s; }
  // Opposite face: the bit a neighbour must have air on for a sight line to pass
  // between two sections through their shared face.
  const OPP = [2, 1, 8, 4, 32, 16];
  const OPPF = [1, 0, 3, 2, 5, 4];          // face index, for the per-cell masks
  const DX = [-1, 1, 0, 0], DZ = [0, 0, -1, 1];
  const OPEN_MASK = new Uint32Array(48).fill(0xffffffff);
  const linked = MC.mesh.linked;            // one definition, in js/mesher.js

  function dropMesh(self, m) {
    const gl = self.gl;
    if (m.vao) self.vao.del(m.vao);
    gl.deleteBuffer(m.vbo); gl.deleteBuffer(m.ibo);
    if (m.bytes) self.stats.bufBytes -= m.bytes;
    // NF-27: a freed buffer may still be what the layout points at, so the
    // tracking has to forget it or the next draw would reuse a dead pointer.
    if (self._layoutVBO === m.vbo) { self._layout = null; self._layoutVBO = null; }
  }

  Renderer.prototype.upload = function (chunk, buckets) {
    const gl = this.gl, D = MC.DIMS;
    const secs = chunk.sections || (chunk.sections = new Array(NSEC));
    const ox = chunk.cx * D.CS, oz = chunk.cz * D.CS;
    let live = 0;
    for (let s = 0; s < NSEC; s++) {
      let rec = secs[s];
      if (!rec) rec = secs[s] = { y0: s * 16, meshes: { op: null, wa: null, gl: null },
                                  sealed: 0, opaque: 0, maxL: 0 };
      const st = buckets.stats && buckets.stats[s];
      rec.airFace = st ? st.airFace : 63;      // no stats = assume air everywhere
      rec.mask = st && st.mask ? st.mask : OPEN_MASK;
      rec.opaque = st ? st.opaque : 0;
      rec.maxL = st ? st.maxL : 0;
      for (const key of ["op", "wa", "gl"]) {
        const bk = buckets[key], old = rec.meshes[key];
        const v0 = bk.secV[s], v1 = bk.secV[s + 1];
        if (v1 === v0) { if (old) dropMesh(this, old); rec.meshes[key] = null; continue; }
        const m = old || { vbo: gl.createBuffer(), ibo: gl.createBuffer(), vao: null };
        if (m.bytes) this.stats.bufBytes -= m.bytes;
        const n = bk.secI[s + 1] - bk.secI[s];
        m.bytes = (v1 - v0) * VSTRIDE + n * (this.uint32 ? 4 : 2);
        this.stats.bufBytes += m.bytes;
        gl.bindBuffer(gl.ARRAY_BUFFER, m.vbo);
        // NF-27: the mesher's buckets are already typed arrays, so this uploads the
        // view it handed over instead of copying ~45k floats into a fresh one.
        gl.bufferData(gl.ARRAY_BUFFER, bk.v.subarray(v0 * VSTRIDE, v1 * VSTRIDE), gl.STATIC_DRAW);
        // Indices are absolute in the merged stream; a section draws from zero.
        const scratch = this._idxScratch && this._idxScratch.length >= n
          ? this._idxScratch : (this._idxScratch = new Uint32Array(n));
        const base = bk.secI[s], src = bk.i;
        for (let q = 0; q < n; q++) scratch[q] = src[base + q] - v0;
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.ibo);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,
          this.uint32 ? scratch.subarray(0, n) : new Uint16Array(scratch.subarray(0, n)),
          gl.STATIC_DRAW);
        m.count = n; m.ox = ox; m.oy = s * 16; m.oz = oz;
        // NF-29: a distant mesh holds coarse cell indices in the position slots, so
        // the shader has to multiply them back up. 1 for everything else.
        m.scale = buckets.scale || 1;
        // A vertex array is built once per mesh record and reused across re-meshes:
        // the buffer *objects* survive, only their contents change, and a VAO records
        // the objects, not the bytes. Bound here so it captures both bindings.
        if (this.vao && !m.vao) {
          m.vao = this.vao.create();
          this.vao.bind(m.vao);
          gl.bindBuffer(gl.ARRAY_BUFFER, m.vbo);
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.ibo);
          pointMesh(this);
          this.vao.bind(null);
        }
        rec.meshes[key] = m;
        live++;
        this.stats.uploads++;
      }
    }
    chunk.meshCount = live;
    chunk.dirty = false;
    chunk.meshSeq = chunk.dseq | 0;    // this mesh has caught up with every write so far
  };

  // Release a chunk's GPU memory. Must run before the chunk leaves the world
  // map, or the buffers leak (they are only ever deleted here and in upload()).
  Renderer.prototype.free = function (chunk) {
    const secs = chunk.sections;
    if (secs) for (let s = 0; s < NSEC; s++) {
      const rec = secs[s];
      if (!rec) continue;
      for (const key of ["op", "wa", "gl"]) {
        const m = rec.meshes[key];
        if (!m) continue;
        dropMesh(this, m);
        rec.meshes[key] = null;
      }
    }
    chunk.meshCount = 0;
    chunk.dirty = true;
  };

  // NF-27 fallback (no OES_vertex_array_object): point the terrain attributes only
  // when the layout or the bound buffer changed. vertexAttribPointer captures the
  // buffer bound at call time, so a new buffer does need new pointers - what the
  // old code wasted was the disable-everything loop in front of them, 16 calls in
  // front of every single chunk draw.
  Renderer.prototype.useMeshLayout = function (vbo) {
    const gl = this.gl;
    if (this._layout === "mesh" && this._layoutVBO === vbo) return;
    this.stats.attribBinds++;
    if (this._layout !== "mesh") resetAttribs(this);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    pointMesh(this);
    this._layout = "mesh"; this._layoutVBO = vbo;
  };

  // Same for the line program (sky quads, wireframe, ghost box): aPos over a bare
  // xyz buffer. aColor is pointed by flatColor itself, always at flatVBO.
  Renderer.prototype.useLineLayout = function (vbo) {
    const gl = this.gl;
    if (this._layout === "line" && this._layoutVBO === vbo) return;
    this.stats.attribBinds++;
    if (this._layout !== "line") resetAttribs(this);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.enableVertexAttribArray(this.laPos);
    gl.vertexAttribPointer(this.laPos, 3, gl.FLOAT, false, 0, 0);
    this._layout = "line"; this._layoutVBO = vbo;
  };

  Renderer.prototype.draw = function (m) {
    const gl = this.gl;
    this.stats.draws++;
    this.stats.tris += m.count / 3;
    // The vertex positions are relative to the section, so the section's corner
    // comes in as a uniform. One extra call per draw buys the 12-byte vertex.
    gl.uniform3f(this.u.uOrg, m.ox, m.oy, m.oz);
    gl.uniform1f(this.u.uScale, m.scale || 1);
    if (this.vao && m.vao) {
      // one call for the whole attribute state, then the draw. The element buffer
      // is rebound anyway: on the software GL the harness runs on, a VAO's element
      // binding does not survive getParameter() sanity checks, and one bind call
      // per draw is cheaper than a second class of stale-state bug.
      this.stats.vaoBinds++;
      this.vao.bind(m.vao);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.ibo);
      gl.drawElements(gl.TRIANGLES, m.count, this.idxt, 0);
      return;
    }
    this.useMeshLayout(m.vbo);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.ibo);
    gl.drawElements(gl.TRIANGLES, m.count, this.idxt, 0);
  };

  Renderer.prototype.clearSelection = function () { this.selCount = 0; };

  // Neighbour reads for the selection shape (a fence's arms point at the fences
  // beside it), bound through slots so no closure is built per frame.
  let SW = null, SX = 0, SY = 0, SZ = 0;
  const atSel = (dx, dy, dz) => SW.get(SX + dx, SY + dy, SZ + dz);

  const SEL_EDGES = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4],
                     [0, 4], [1, 5], [2, 6], [3, 7]];

  // Fill this.selVBO with the outline of the block at (x, y, z), or reset to the
  // plain cube when it is a plain cube. Called once per frame from game.js.
  Renderer.prototype.setSelection = function (world, x, y, z) {
    const id = world.get(x, y, z);
    if (!id || !MC.hasShape(id)) { this.selCount = 0; return; }
    const gl = this.gl, buf = this._selBuf;
    SW = world; SX = x; SY = y; SZ = z;
    let w = 0, boxes = 0;
    MC.forEachBox(id, world.metaAt(x, y, z), atSel, function (x0, y0, z0, x1, y1, z1) {
      if (boxes >= 8) return;
      boxes++;
      // grow the box a hair so its edges sit outside the faces they trace
      const mx = (x0 + x1) / 2, my = (y0 + y1) / 2, mz = (z0 + z1) / 2;
      const gx = (x1 - x0) / 2 + 0.004, gy = (y1 - y0) / 2 + 0.004, gz = (z1 - z0) / 2 + 0.004;
      const C = [[mx - gx, my - gy, mz - gz], [mx + gx, my - gy, mz - gz],
                 [mx + gx, my - gy, mz + gz], [mx - gx, my - gy, mz + gz],
                 [mx - gx, my + gy, mz - gz], [mx + gx, my + gy, mz - gz],
                 [mx + gx, my + gy, mz + gz], [mx - gx, my + gy, mz + gz]];
      for (const [a, b] of SEL_EDGES) {
        buf[w++] = C[a][0]; buf[w++] = C[a][1]; buf[w++] = C[a][2];
        buf[w++] = C[b][0]; buf[w++] = C[b][1]; buf[w++] = C[b][2];
      }
    });
    if (!boxes) { this.selCount = 0; return; }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.selVBO);
    if (!this._selAlloc) { this._selAlloc = true; gl.bufferData(gl.ARRAY_BUFFER, buf, gl.DYNAMIC_DRAW); }
    else gl.bufferSubData(gl.ARRAY_BUFFER, 0, buf.subarray(0, w));
    this.selCount = w / 3;
  };

  Renderer.prototype.render = function (world, cam, env, highlight, ghost) {
    const gl = this.gl, D = MC.DIMS;
    const w = this.canvas.width, h = this.canvas.height;
    gl.viewport(0, 0, w, h);
    gl.clearColor(env.sky[0], env.sky[1], env.sky[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(this.prog);
    // NF-27: no bindAttribs at the top either - the first chunk draw of the frame
    // sets the attribute state up (a VAO bind, or useMeshLayout).
    gl.uniformMatrix4fv(this.u.uProj, false, cam.proj);
    gl.uniformMatrix4fv(this.u.uView, false, cam.view);
    gl.uniform1i(this.u.uTex, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.uniform3fv(this.u.uFog, env.fogSky || env.horizon || env.sky);  // Stage 6: warm dawn/dusk fog colour
    gl.uniform3fv(this.u.uLight, env.light);
    gl.uniform1f(this.u.uNear, env.fogNear);
    gl.uniform1f(this.u.uFar, env.fogFar);      // the fog profile is measured to
    // fogFar, not to the projection's far plane. uK is the strength of that
    // profile: 1 - exp(-uK) = 0.988 at fogFar.
    gl.uniform1f(this.u.uK, MC.FOG_K);
    // The sky half of the light field, scaled by the time of day. Left at 1: the
    // day/night cycle already dims everything through uLight, and moving it over
    // to uDay is a lighting change that wants its own gate, not a ride along with
    // a vertex-format change.
    // NF-40: the sky half of a vertex is scaled by the clock. uFloor is the darkest
    // a sky-lit face can get - it rides with the day factor so a new-moon midnight
    // is genuinely dark instead of pinned to the daytime floor.
    gl.uniform1f(this.u.uDay, env.dayLight === undefined ? 1 : env.dayLight);
    gl.uniform1f(this.u.uFloor, env.floor === undefined ? 0.26667 : env.floor);
    gl.uniform1f(this.u.uBright, env.bright === undefined ? 1 : env.bright);
    gl.uniform1f(this.u.uGamma, env.gamma === undefined ? 1 : env.gamma);
    // NF-37: the dome first, then the sun, moon and stars on top of it, then the
    // terrain over both. env.zenith is only present when the caller built a sky
    // palette, so pages that pass the old flat env still get their clear colour.
    if (env.zenith && env.horizon && env.ground && env.sunDir && env.sunTint) this.skyGradient(cam, env);
    this.sky(cam, env);

    // back-to-front order for the transparent passes (frustum-culled)
    MC.mat.mul(cam.proj, cam.view, this._vp);
    MC.frustumPlanes(this._vp, this._planes);
    // NF-27: the draw list is reused. It used to allocate an array plus one {c,d}
    // object per visible chunk per frame - ~200 objects at render distance 8.
    const order = this._order;
    let on = 0;
    for (let i = 0; i < world.active.length; i++) {
      const c = world.active[i];
      const x0 = c.cx * D.CS, z0 = c.cz * D.CS;
      if (!MC.boxVisible(this._planes, x0, 0, z0, x0 + D.CS, D.H, z0 + D.CS)) continue;
      const dx = x0 + 8 - cam.pos[0], dz = z0 + 8 - cam.pos[2];
      const slot = order[on] || (order[on] = { c: null, d: 0 });
      slot.c = c; slot.d = dx * dx + dz * dz;
      on++;
    }
    order.length = on;
    order.sort(this._byDist);
    this.visible = on;

    // NF-26: which sections can the camera possibly see?
    //
    // A mesh is only ever faces pressed against a cell that light gets through.
    // So a section is wasted work when no ray from the camera can reach any such
    // cell. Rays travel through air, and air only continues from one section to
    // the next where *both* sides have an open cell at the same place on the face
    // they share - which makes the question a flood fill over the sections in
    // front of the camera, starting at the one the camera is inside.
    //
    // The masks are per cell on the face, not per face, and that is what makes it
    // work: the generator riddles rock with pockets of air, so "some air somewhere
    // on this 16x16 face" is true almost everywhere and would connect everything.
    // Requiring the two sides to line up on the same cell cuts it down to the air
    // that is actually continuous.
    //
    // A section is only culled when all six of its neighbours are in the list, so
    // a chunk at the edge of the loaded disc, or one whose neighbour has not been
    // generated yet, always stays drawn.
    const px = cam.pos[0], py = cam.pos[1], pz = cam.pos[2];
    let cull = this.cullSections;
    const nodeCount = on * NSEC;
    let reach = this._reach, air = this._air, stack = this._stack;
    if (!reach || reach.length < nodeCount) {
      reach = this._reach = new Uint8Array(nodeCount);
      air = this._air = new Uint8Array(nodeCount);
      stack = this._stack = new Int32Array(nodeCount);
    }
    // A section is only culled when its neighbours are accounted for, and there
    // are two different reasons a neighbour might not be in the list. A chunk the
    // frustum rejected cannot be on a ray to anything drawn - a frustum is convex,
    // so a ray to a visible point never leaves it - and treating it as unreachable
    // is sound. A chunk that has not been generated at all is a different matter:
    // the void beyond it shows sky, and faces pointing at that void are exactly
    // what you see, so a section next to the edge of the loaded world stays drawn.
    const loaded = this._loaded || (this._loaded = new Map());
    loaded.clear();
    for (let i = 0; i < world.active.length; i++) {
      const c = world.active[i];
      loaded.set((c.cx + 2048) * 4096 + (c.cz + 2048), 1);
    }
    const masks = this._masks || (this._masks = []);
    const nodeOf = this._nodeOf || (this._nodeOf = new Map());
    nodeOf.clear();
    reach.fill(0, 0, nodeCount); air.fill(0, 0, nodeCount);
    for (let i = 0; i < on; i++) {
      const c = order[i].c, sc = c.sections;
      for (let s = 0; s < NSEC; s++) {
        const nd = i * NSEC + s, r = sc && sc[s];
        nodeOf.set(nodeKey(c.cx, c.cz, s), nd);
        air[nd] = r ? r.airFace : 0;
        masks[nd] = r && r.mask ? r.mask : OPEN_MASK;
      }
    }
    let start;
    if (cull) {
      start = nodeOf.get(nodeKey(Math.floor(px / D.CS) | 0, Math.floor(pz / D.CS) | 0,
                                 (Math.floor(py / SEC_H) | 0)));
      // The camera's own chunk is not in the draw list (paused, or a gate that
      // moved the player this frame): nothing can be proven hidden, so draw all.
      if (start === undefined) cull = false;
    }
    if (cull) {
      let sp = 1; stack[0] = start; reach[start] = 1;
      while (sp > 0) {
        const nd = stack[--sp], s = nd % NSEC, af = air[nd], m = masks[nd];
        if (s > 0 && !reach[nd - 1] && (af & 16) && (air[nd - 1] & 32) &&
            linked(m, 32, masks[nd - 1], 40)) { reach[nd - 1] = 1; stack[sp++] = nd - 1; }
        if (s < NSEC - 1 && !reach[nd + 1] && (af & 32) && (air[nd + 1] & 16) &&
            linked(m, 40, masks[nd + 1], 32)) { reach[nd + 1] = 1; stack[sp++] = nd + 1; }
        const c = order[(nd / NSEC) | 0].c;
        for (let f = 0; f < 4; f++) {
          if (!(af & (1 << f))) continue;
          const nb = nodeOf.get(nodeKey(c.cx + DX[f], c.cz + DZ[f], s));
          if (nb === undefined || reach[nb] || !(air[nb] & OPP[f]) ||
              !linked(m, f * 8, masks[nb], OPPF[f] * 8)) continue;
          reach[nb] = 1; stack[sp++] = nb;
        }
      }
    }

    for (let i = 0; i < on; i++) {
      const o = order[i], sc = o.c.sections;
      let skip = -1;
      if (sc) {
        skip = 0;
        const x0 = o.c.cx * D.CS, z0 = o.c.cz * D.CS;
        for (let s = 0; s < NSEC; s++) {
          const r = sc[s];
          if (!r || (!r.meshes.op && !r.meshes.wa && !r.meshes.gl)) {
            if (r) this.stats.sectionsEmpty++;
            continue;
          }
          this.stats.sectionsSeen++;
          // The cheapest cut of all, and it needs no idea what is in the way: the
          // frustum test used to be against the chunk's whole 16x64x16 column, so
          // a section 40 blocks above the horizon still drew. Now it is the 16x16x16
          // box itself.
          if (!MC.boxVisible(this._planes, x0, r.y0, z0, x0 + D.CS, r.y0 + SEC_H, z0 + D.CS)) {
            skip |= 1 << s; this.stats.sectionsOut++; continue;
          }
          if (!cull) continue;
          const nd = i * NSEC + s;
          if (reach[nd]) continue;
          // Hidden unless some neighbour the flood did reach is open opposite one
          // of this section's own open cells: that is where its outer faces would
          // be seen from.
          let hidden = 1;
          for (let f = 0; f < 6 && hidden; f++) {
            let nb;
            if (f < 4) {
              const nk = (o.c.cx + DX[f] + 2048) * 4096 + (o.c.cz + DZ[f] + 2048);
              if (!loaded.has(nk)) {
                // Beyond the loaded world is void showing sky. The only faces this
                // section has pointing that way are the ones against its own open
                // cells, so with no air on this face nothing points into the void.
                if (air[nd] & (1 << f)) { hidden = 0; break; }
                continue;
              }
              nb = nodeOf.get(nk * NSEC + s);
            } else if (f === 4) {
              // Nothing under the world, and the same argument as the void edge.
              if (s === 0) { if (air[nd] & 16) { hidden = 0; break; } continue; }
              nb = nd - 1;
            } else {
              if (s === NSEC - 1) { if (air[nd] & 32) { hidden = 0; break; } continue; }
              nb = nd + 1;
            }
            // A side neighbour that is loaded but not in the list was rejected by
            // the frustum, so it cannot be where a sight line comes from; only a
            // neighbour the flood reached, and that is open opposite one of this
            // section's own cells, keeps it drawn.
            if (nb !== undefined && reach[nb] && (air[nb] & OPP[f]) &&
                linked(masks[nd], f * 8, masks[nb], OPPF[f] * 8)) hidden = 0;
          }
          if (hidden) { skip |= 1 << s; this.stats.sectionsCulled++; }
        }
      }
      o.skip = skip;
    }

    gl.disable(gl.BLEND);
    gl.uniform1f(this.u.uAlpha, 1);
    // Sections bottom to top, chunks back to front: the same order the old single
    // per-chunk bucket produced, so transparent blending does not shift.
    for (const o of order) { const sc = o.c.sections; if (!sc) continue; const skip = o.skip;
      for (let s = 0; s < NSEC; s++) { if (skip & (1 << s)) continue;
        const r = sc[s]; if (r && r.meshes.op) this.draw(r.meshes.op); } }

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.uniform1f(this.u.uAlpha, 0.78);
    for (const o of order) { const sc = o.c.sections; if (!sc) continue; const skip = o.skip;
      for (let s = 0; s < NSEC; s++) { if (skip & (1 << s)) continue;
        const r = sc[s]; if (r && r.meshes.wa) this.draw(r.meshes.wa); } }

    gl.uniform1f(this.u.uAlpha, 1);
    for (const o of order) { const sc = o.c.sections; if (!sc) continue; const skip = o.skip;
      for (let s = 0; s < NSEC; s++) { if (skip & (1 << s)) continue;
        const r = sc[s]; if (r && r.meshes.gl) this.draw(r.meshes.gl); } }
    gl.depthMask(true);

    // Break progress: the crack-skinned cube. It sits 0.002 outside the block on
    // every side, so the depth test puts it in front of the face it is cracking,
    // and the shader's alpha discard means only the crack lines paint anything.
    if (this._crackCount > 0) {
      this.useMeshLayout(this.crackVBO);
      gl.uniform3fv(this.u.uOrg, this._crackOrg);
      // The crack cube is one block, not a coarse cell: uScale is whatever the last
      // terrain draw left behind, and a distant section at 4x would inflate it.
      gl.uniform1f(this.u.uScale, 1);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.crackIBO);
      this.stats.otherDraws++;
      gl.drawElements(gl.TRIANGLES, this._crackCount * 36, this.idxt, 0);
    }

    // The selection wireframe (the block the crosshair is on) and NF-09's ghost box
    // (the empty cell a placement would fill). Same cube, two colours: the dark one
    // marks what a left-click breaks, the light translucent one marks what a
    // right-click fills, so the two can never be confused for each other.
    if (highlight || ghost) {
      gl.useProgram(this.lprog);
      gl.uniformMatrix4fv(this.lu.uProj, false, cam.proj);
      gl.uniformMatrix4fv(this.lu.uView, false, cam.view);
      gl.uniform1f(this.lu.uAlpha, 1);
      this.useLineLayout(this.lineVBO);
      if (highlight) {
        // A shaped block gets its own outline; everything else gets the cube.
        const shaped = this.selCount > 0;
        if (shaped) this.useLineLayout(this.selVBO);
        gl.uniform3fv(this.lu.uOff, highlight);
        this.flatColor(0.08, 0.09, 0.11, shaped ? this.selCount : this.lineCount);
        this.stats.otherDraws++;
        gl.drawArrays(gl.LINES, 0, shaped ? this.selCount : this.lineCount);
      }
      if (ghost) {
        // back to the cube: a shaped highlight above may have switched the layout
        this.useLineLayout(this.lineVBO);
        // 75 % over whatever is behind it. depthMask off so the box never hides the
        // terrain it is drawn on top of, and the cube is already 1.002 wide, so its
        // edges sit outside the cell faces and cannot z-fight with them.
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.depthMask(false);
        gl.uniform1f(this.lu.uAlpha, 0.75);
        gl.uniform3fv(this.lu.uOff, ghost);
        this.flatColor(0.95, 0.97, 1.0, this.lineCount);
        this.stats.otherDraws++;
        gl.drawArrays(gl.LINES, 0, this.lineCount);
        gl.depthMask(true);
        gl.disable(gl.BLEND);
        gl.uniform1f(this.lu.uAlpha, 1);
      }
      gl.useProgram(this.prog);
    }

    // Stage 3: debris, as billboarded quads. Each carries its own alpha, so a
    // fresh burst stays bright while an older one fades next to it (F-17).
    if (this._particles && this._particles.length) {
      const view = cam.view;
      const right = this._right, up = this._up;   // NF-27: reused, was two arrays a frame
      right[0] = view[0]; right[1] = view[4]; right[2] = view[8];
      up[0] = view[1]; up[1] = view[5]; up[2] = view[9];
      const tanHalf = 1 / (cam.proj[5] || 1);
      const verts = MC.particleQuads(this._pBuf, this._particles,
        right, up, tanHalf, h, cam.pos);
      if (verts > 0) {
        gl.useProgram(this.pprog);
        gl.uniformMatrix4fv(this.pu.uProj, false, cam.proj);
        gl.uniformMatrix4fv(this.pu.uView, false, cam.view);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.depthMask(false);
        const stride = MC.PARTICLE_FLOATS * 4;
        // NF-27: re-point only when the layout changed (see useMeshLayout).
        if (this._layout !== "particle") {
          this.stats.attribBinds++;
          resetAttribs(this);
          gl.bindBuffer(gl.ARRAY_BUFFER, this.particleVBO);
          gl.enableVertexAttribArray(this.paPos);
          gl.vertexAttribPointer(this.paPos, 3, gl.FLOAT, false, stride, 0);
          gl.enableVertexAttribArray(this.paCol);
          gl.vertexAttribPointer(this.paCol, 3, gl.FLOAT, false, stride, 12);
          gl.enableVertexAttribArray(this.paA);
          gl.vertexAttribPointer(this.paA, 1, gl.FLOAT, false, stride, 24);
          this._layout = "particle"; this._layoutVBO = this.particleVBO;
        } else {
          gl.bindBuffer(gl.ARRAY_BUFFER, this.particleVBO);   // the buffer binding is not part of the layout
        }
        // The one view this path still makes: WebGL1 bufferSubData takes no length
        // argument, so uploading only the live prefix needs a subarray. Steady
        // state has no particles, so it costs nothing when nothing is breaking.
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, this._pBuf.subarray(0, verts * MC.PARTICLE_FLOATS));
        this.stats.otherDraws++;
        gl.drawArrays(gl.TRIANGLES, 0, verts);
        this.particleCount = verts;
        gl.depthMask(true);
        gl.disable(gl.BLEND);
      }
      gl.useProgram(this.prog);
    } else {
      this.particleCount = 0;
    }

    // NF-14, decision D4: the context is created without preserveDrawingBuffer,
    // because that flag makes the browser keep a readable copy of every frame - a cost
    // paid on every frame forever to support a key pressed once. So a screenshot has to
    // read the pixels while they are still here, which is inside the frame that drew
    // them. The game asks; this is where the answer comes out.
    if (this._capture) {
      const cb = this._capture;
      this._capture = null;
      const pw = gl.drawingBufferWidth, ph = gl.drawingBufferHeight;
      const px = new Uint8Array(pw * ph * 4);
      gl.readPixels(0, 0, pw, ph, gl.RGBA, gl.UNSIGNED_BYTE, px);
      cb(px, pw, ph);
    }
  };

  // Ask for the pixels of the next rendered frame: cb(px, w, h), bottom row first
  // (that is what readPixels gives). One capture at a time; a second request replaces
  // the first, so a stuck request can never pile up readPixels calls.
  Renderer.prototype.requestCapture = function (cb) {
    this._capture = cb;
  };

  // The crack cube's six faces, wound counter-clockwise seen from outside (the
  // renderer culls back faces), with the corner UVs of the crack tile.
  const CRACK_FACES = [
    { c: [[1,-1,1],[1,-1,-1],[1,1,-1],[1,1,1]],   uv: [[0,0],[1,0],[1,1],[0,1]] },
    { c: [[-1,-1,-1],[-1,-1,1],[-1,1,1],[-1,1,-1]], uv: [[0,0],[1,0],[1,1],[0,1]] },
    { c: [[-1,1,1],[1,1,1],[1,1,-1],[-1,1,-1]],   uv: [[0,0],[1,0],[1,1],[0,1]] },
    { c: [[-1,-1,-1],[1,-1,-1],[1,-1,1],[-1,-1,1]], uv: [[0,0],[1,0],[1,1],[0,1]] },
    { c: [[-1,-1,1],[1,-1,1],[1,1,1],[-1,1,1]],   uv: [[0,0],[1,0],[1,1],[0,1]] },
    { c: [[1,-1,-1],[-1,-1,-1],[-1,1,-1],[1,1,-1]], uv: [[0,0],[1,0],[1,1],[0,1]] }
  ];

  // Update the break overlay from game state (Stage 5).
  // targets: [{ x, y, z, progress }] where progress is a 0..1 fraction of the
  // block's hardness; the stage tile is picked from it.
  Renderer.prototype.setBreakTargets = function (targets) {
    const gl = this.gl;
    if (!targets || targets.length === 0) { this._crackCount = 0; return; }
    const T = MC.textures, GRID = T.GRID, INV = 1 / GRID;
    const n = Math.min(targets.length, this.CRACK_MAX);
    // NF-27: one buffer for the crack cube, reused. It used to allocate a fresh
    // Float32Array every frame a break was in progress. NF-25 made it the same
    // 12-byte vertex the terrain uses, so useMeshLayout covers it unchanged.
    const arr = this._crackBuf || (this._crackBuf = new Uint8Array(this.CRACK_MAX * 24 * 12));
    const w16 = this._crackW || (this._crackW = new Uint16Array(arr.buffer));
    // Positions are u16 at 1/256 of a cell, so they cannot go negative: the origin
    // sits a whole block under and to the -x/-z side of the nearest target. The
    // cube is 1.004x the block, so the farthest offset is 1.502 cells from there.
    let ox = Infinity, oy = Infinity, oz = Infinity;
    for (let i = 0; i < n; i++) {
      ox = Math.min(ox, targets[i].x); oy = Math.min(oy, targets[i].y); oz = Math.min(oz, targets[i].z);
    }
    ox = Math.floor(ox) - 1; oy = Math.floor(oy) - 1; oz = Math.floor(oz) - 1;
    this._crackOrg[0] = ox; this._crackOrg[1] = oy; this._crackOrg[2] = oz;
    let v = 0;
    for (let i = 0; i < n; i++) {
      const t = targets[i];
      const frac = Math.max(0, Math.min(1, t.progress || 0));
      const stage = Math.min(T.CRACK_STAGES - 1, Math.floor(frac * T.CRACK_STAGES));
      const tile = T.CRACK_FIRST + stage;
      const tx = tile % GRID, ty = tile / GRID | 0;
      const cx = t.x + 0.5, cy = t.y + 0.5, cz = t.z + 0.5, h = 0.502;   // 1.004x the block
      for (const f of CRACK_FACES) {
        for (let k = 0; k < 4; k++) {
          const c = f.c[k], o = v * 6, b = v * 12;
          w16[o] = Math.round((cx + c[0] * h - ox) * 256);
          w16[o + 1] = Math.round((cy + c[1] * h - oy) * 256);
          w16[o + 2] = Math.round((cz + c[2] * h - oz) * 256);
          // the same 0.02-texel inset the mesher uses, so no bleed from the tile next door
          arr[b + 6] = Math.round((tx + 0.02 + 0.96 * f.uv[k][0]) * INV * 255);
          arr[b + 7] = Math.round((ty + 0.02 + 0.96 * f.uv[k][1]) * INV * 255);
          // Full light on both halves: the crack is a UI overlay, and the shader
          // scales the sky half by uDay, so a breaking block would otherwise go
          // dark at night.
          arr[b + 8] = 15; arr[b + 9] = 15; arr[b + 10] = 255; arr[b + 11] = 255;
          v++;
        }
      }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.crackVBO);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, arr.subarray(0, v * 12));
    this._crackCount = n;
  };

  // Stage 3: hand the renderer the live particle list. The quads are built in
  // render(), where the camera basis and the viewport height are known; this only
  // keeps the reference (F-17).
  Renderer.prototype.setParticles = function (particles) {
    this._particles = (particles && particles.length) ? particles : null;
  };

  MC.Renderer = Renderer;
})(window.MC);
