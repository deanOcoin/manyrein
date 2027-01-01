// One offscreen WebGL context serves the whole window. Each view retains just
// its last frame, so an open menu doesn't need four independent GPU renderers.
import { skyFor } from "./sky.mjs";
import { fallback } from "./space-fallback.mjs";
import { planets } from "./planets.mjs";
import { galaxies } from "./galaxies.mjs";

const vertex = `#version 300 es
void main() {
  vec2 xy=vec2(gl_VertexID==1 ? 3. : -1., gl_VertexID==2 ? 3. : -1.);
  gl_Position=vec4(xy,0.,1.);
}`;
const fragment = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler3D;
uniform sampler3D weather;
uniform vec2 resolution;
uniform vec3 camera;
uniform int family, level;
uniform float seed;
out vec4 pixel;
const float PI=3.14159265359;
mat2 rot(float a) { float c=cos(a),s=sin(a); return mat2(c,s,-s,c); }
float noise3(vec3 p) { return textureLod(weather,(p+.5)/64.,0.).r; }
float fbm(vec3 p) {
  return (.53*noise3(p)+.267*noise3(p.yzx*2.07+1.3)
         +.134*noise3(p.zxy*4.21-4.89)+.069*noise3(p*8.31+7.04));
}
float hash21(vec2 v) {
  vec3 p=fract(vec3(v.xyx)*vec3(.1031,.1030,.0973));
  p+=dot(p,p.yzx+33.33);
  return fract((p.x+p.y)*p.z);
}

// Project rays onto a cube of distant, stationary star fields. Size stars
// against the pixel footprint so they stay visible in tiny preview rows.
float dustStars(vec2 st,float scale,float density,float blur) {
  st=st*scale+seed*19.;
  vec2 cell=floor(st);
  float h=hash21(cell);
  vec2 p=fract(st)-.25-.5*fract(h*vec2(97.13,219.27));
  float size=min(.19, .028+scale*blur);
  float r2=dot(p,p)/(size*size);
  float power=smoothstep(1.-density,1.,h);
  float flare=max(0.,1.-r2*.037)*exp(-min(abs(p.x),abs(p.y))*120.);
  return power*(.92*exp(-r2*1.65)+.12*exp(-r2*.115)+step(.994,h)*.66*flare);
}
vec3 heavens(vec3 d) {
  vec3 n=d;
  n.xz=rot(.21*seed)*n.xz;
  vec3 a=abs(n);
  vec2 uv=a.z>=max(a.x,a.y) ? n.xy/a.z : a.y>a.x ? n.xz/a.y : n.zy/a.x;
  float blur=.39/resolution.y;
  float stars=.71*dustStars(uv,61.,.24,blur)+.47*dustStars(uv,153.,.34,blur)
             +.88*dustStars(uv,22.,.098,blur);
  vec3 p=d*3.84+vec3(seed*17.,6.25+float(level),4.3);
  float clouds=fbm(p*1.45+fbm(p*1.34)*1.78);
  float trail = fbm(p*vec3(3.,7.,3.)+clouds*3.1);
  float dust=pow(clamp((clouds-.22)*1.75,0.,1.),2.)*(.27+trail*trail);
  vec3 deep=family==0 ? vec3(.132,.097,.34) : family==1 ? vec3(.032,.175,.323) : vec3(.24,.064,.154);
  vec3 hot=family==0 ? vec3(.58,.134,.42) : family==1 ? vec3(.01,.43,.44) : vec3(.73,.25,.055);
  float lane=smoothstep(.26,.77,trail);
  vec3 cloud=mix(deep,hot,lane*lane)*dust;
  vec3 tint=vec3(.78,.86,1.)+hot*.49;
  return vec3(.015,.022,.067)+cloud+deep*.11+tint*stars*(.29+1.08*dust);
}

${planets}
${galaxies}

void main() {
  float yaw=camera.x, pitch=camera.y;
  // Orbit an actual fixed target. The field of view follows the zoom lens.
  vec3 ro=vec3(0.,0.,5.);
  vec2 xy=(gl_FragCoord.xy-.5*resolution)/resolution.y;
  vec3 rd=normalize(vec3(xy*2.8/camera.z,-5.));
  rd.yz=rot(-pitch)*rd.yz;
  ro.yz=rot(-pitch)*ro.yz;
  rd.xz=rot(-yaw)*rd.xz;
  ro.xz=rot(-yaw)*ro.xz;
  vec3 bg=heavens(rd);
  vec3 c=level==3 ? galaxy(ro,rd,bg) : solarSystem(ro,rd,bg);
  // Keep the texture in sunlit clouds and ice up to the glare threshold.
  vec3 peak=max(c-vec3(.79),vec3(0.));
  c=min(c,vec3(.79))+.21*(1.-exp(-peak/.21));
  pixel=vec4(c,1.);
}`;

async function programFor(gl) {
  const parallel = gl.getExtension("KHR_parallel_shader_compile");
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  // Keep the first screen and composer responsive during cold shader compilation.
  if (parallel) {
    while (!gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)) {
      if (gl.isContextLost()) return null;
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  }
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl
      .getAttachedShaders(program)
      .map((s) => gl.getShaderInfoLog(s))
      .join("\n");
    throw Error(log || gl.getProgramInfoLog(program));
  }
  gl.useProgram(program);
  // Repeatable, trilinearly filtered volume shared by weather, gas and terrain.
  let n = 472845;
  const noise = new Uint8Array(64 * 64 * 64);
  for (let i = 0; i < noise.length; i++) {
    n = (Math.imul(n, 1664525) + 1013904223) >>> 0;
    noise[i] = n >>> 24;
  }
  gl.bindTexture(gl.TEXTURE_3D, gl.createTexture());
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texImage3D(gl.TEXTURE_3D, 0, gl.R8, 64, 64, 64, 0, gl.RED, gl.UNSIGNED_BYTE, noise);
  const loc = (name) => gl.getUniformLocation(program, name);
  const u = Object.fromEntries(["resolution", "family", "level", "seed", "camera"].map((k) => [k, loc(k)]));
  return (ctx, scene, yaw, pitch, zoom) => {
    const { width: w, height: h } = ctx.canvas;
    const canvas = gl.canvas;
    // A single allocation even when animating a small menu and banner together.
    if (canvas.width < w) canvas.width = Math.ceil(w / 128) * 128;
    if (canvas.height < h) canvas.height = Math.ceil(h / 128) * 128;
    gl.viewport(0, 0, w, h);
    gl.uniform2f(u.resolution, w, h);
    gl.uniform1i(u.family, scene.family);
    gl.uniform1i(u.level, scene.level);
    gl.uniform1f(u.seed, scene.seed);
    gl.uniform3f(u.camera, yaw, pitch, zoom);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    ctx.drawImage(canvas, 0, canvas.height - h, w, h, 0, 0, w, h);
  };
}

let renderer;
let context;
let loading;
function prepare() {
  if (renderer !== undefined || loading) return;
  const canvas = document.createElement("canvas");
  context = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, stencil: false });
  if (!context) return (renderer = null);
  const init = () => {
    renderer = undefined;
    loading = programFor(context).then(
      (paint) => {
        renderer = paint;
      },
      (error) => {
        console.warn("3D preview unavailable", error);
        renderer = null;
      },
    );
  };
  canvas.addEventListener("webglcontextlost", (event) => {
    event.preventDefault();
    renderer = null;
  });
  canvas.addEventListener("webglcontextrestored", init);
  init();
}

export function createView(container) {
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  const ctx = canvas.getContext("2d", { alpha: false });
  container.append(canvas);
  let dropped = false,
    queued;
  function render(slug, effort, camera = {}) {
    const { yaw = 0, pitch = 0, zoom = 1 } = camera;
    if (dropped || !ctx) return;
    const w = container.clientWidth,
      h = container.clientHeight;
    prepare();
    if (renderer === undefined) {
      // Coalesce frames until the program is linked. The local poster is
      // visible immediately and only the most recent angle is ever drawn.
      if (!queued)
        loading.then(() => {
          const latest = queued;
          queued = undefined;
          if (latest && !dropped) render(...latest);
        });
      queued = [slug, effort, camera];
      return;
    }
    if (!w || !h) return;
    const ratio = Math.min(
      Math.max(devicePixelRatio, h <= 210 ? 2 : 1),
      2,
      Math.sqrt(1300000 / (w * h)),
      2048 / w,
      1400 / h,
    );
    const width = Math.max(1, Math.round(w * ratio)),
      height = Math.max(1, Math.round(h * ratio));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const art = skyFor(slug, effort);
    if (renderer && !context.isContextLost()) {
      renderer(ctx, art, yaw, pitch, zoom);
      canvas.dataset.renderer = "webgl";
    } else {
      canvas.dataset.renderer = "fallback";
      fallback(ctx, art, yaw, pitch, zoom);
    }
  }
  return {
    render,
    dispose() {
      queued = undefined;
      dropped = true;
      canvas.remove();
      canvas.width = canvas.height = 1;
    },
  };
}
