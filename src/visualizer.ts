// GPU visualizer: a single full-screen fragment shader reads the spectrum,
// peak caps and waveform from a small data texture and draws one of several
// modes. Everything is resolution-independent and runs at display refresh.

export type VizMode = "spectrum" | "radial" | "scope";
export const VIZ_MODES: { id: VizMode; label: string }[] = [
  { id: "spectrum", label: "Spectrum" },
  { id: "radial", label: "Halo" },
  { id: "scope", label: "Scope" },
];

const BANDS = 64;
const WAVE = 256;

const VERT = `#version 300 es
in vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }`;

const FRAG = `#version 300 es
precision highp float;
uniform sampler2D u_data;
uniform vec2 u_res;
uniform float u_time;
uniform float u_bass;
uniform int u_mode;
uniform vec3 u_pal[3];
out vec4 o;

float spec(int i){ return texelFetch(u_data, ivec2(clamp(i,0,63),0), 0).r; }
float peak(int i){ return texelFetch(u_data, ivec2(clamp(i,0,63),1), 0).r; }
float wave(float x){
  float fx = clamp(x,0.0,1.0) * 255.0;
  int i = int(floor(fx));
  float a = texelFetch(u_data, ivec2(clamp(i,0,255),2), 0).r;
  float b = texelFetch(u_data, ivec2(clamp(i+1,0,255),2), 0).r;
  return mix(a, b, fract(fx)) * 2.0 - 1.0;
}
vec3 pal(float t){
  t = clamp(t, 0.0, 1.0);
  vec3 a = u_pal[0];
  vec3 b = u_pal[1];
  vec3 c = u_pal[2];
  return t < 0.5 ? mix(a, b, t * 2.0) : mix(b, c, t * 2.0 - 1.0);
}

void main(){
  vec2 uv = gl_FragCoord.xy / u_res;
  float aspect = u_res.x / u_res.y;
  vec3 col = vec3(0.035, 0.038, 0.047);
  // soft ambient glow that breathes with the bass
  col += pal(0.2) * 0.10 * u_bass * smoothstep(1.1, 0.0, length((uv - vec2(0.5, 0.15)) * vec2(aspect * 0.6, 1.0)));

  if (u_mode == 0) {
    float base = 0.26;
    float N = 64.0;
    float x = uv.x * N;
    int i = int(floor(x));
    float f = fract(x);
    float px = N / u_res.x;
    float gap = smoothstep(0.10, 0.10 + px, f) * (1.0 - smoothstep(0.90 - px, 0.90, f));
    float top = 1.0 - base - 0.06;
    float h = spec(i) * top;
    float y = uv.y - base;
    if (y >= 0.0) {
      float bar = (1.0 - smoothstep(h - 0.004, h, y)) * gap;
      col = mix(col, pal(y / top) * (0.65 + 0.45 * (y / max(h, 1e-3))), bar);
      float pk = peak(i) * top + 0.012;
      float cap = (1.0 - smoothstep(0.004, 0.009, abs(y - pk))) * gap;
      col += vec3(1.0, 0.88, 0.66) * cap * 0.9;
      col += pal(0.6) * gap * spec(i) * 0.35 * exp(-max(y - h, 0.0) * 30.0);
    } else {
      float ry = -y;
      float refl = (1.0 - smoothstep(h * 0.45 - 0.004, h * 0.45, ry)) * gap;
      col += pal(0.25) * refl * 0.22 * (1.0 - ry / base);
    }
    col += vec3(1.0, 0.5, 0.2) * 0.25 * (1.0 - smoothstep(0.0, 0.004, abs(y)));
  } else if (u_mode == 1) {
    vec2 p = (gl_FragCoord.xy - 0.5 * u_res) / min(u_res.x, u_res.y);
    float r = length(p);
    float a = atan(p.y, p.x) + u_time * 0.08;
    float t = fract(a / 6.2831853 + 0.25);
    float s = abs(t * 2.0 - 1.0);
    float fi = s * 63.0;
    int i = int(floor(fi));
    float v = mix(spec(i), spec(i + 1), fract(fi));
    float R0 = 0.16 + 0.04 * u_bass;
    float R1 = R0 + 0.03 + v * 0.22;
    float seg = fract(fi);
    float spoke = smoothstep(0.0, 0.25, seg) * (1.0 - smoothstep(0.75, 1.0, seg));
    float ring = smoothstep(R0 - 0.003, R0, r) * (1.0 - smoothstep(R1 - 0.003, R1, r)) * spoke;
    col = mix(col, pal((r - R0) / 0.25), ring);
    col += pal(0.1) * 0.7 * exp(-abs(r - R0) * 70.0) * (0.35 + u_bass);
    col += pal(0.9) * 0.18 * (1.0 - smoothstep(0.0, R0, r)) * u_bass;
    float pk = mix(peak(i), peak(i + 1), fract(fi));
    col += vec3(1.0, 0.85, 0.6) * 0.8 * (1.0 - smoothstep(0.0, 0.004, abs(r - (R0 + 0.04 + pk * 0.22)))) * spoke;
  } else {
    // oscilloscope with a glowing beam; distance to the curve sampled nearby
    float d = 1e9;
    for (int k = -8; k <= 8; k++) {
      float dx = float(k);
      float x = uv.x + dx / u_res.x;
      float wy = (0.5 + wave(x) * 0.38) * u_res.y;
      d = min(d, length(vec2(dx, gl_FragCoord.y - wy)));
    }
    float grid = 1.0 - smoothstep(0.0, 1.2, abs(uv.y - 0.5) * u_res.y);
    col += vec3(0.12) * grid * 0.4;
    col += pal(0.45) * exp(-d * 0.22) * (0.55 + u_bass * 0.6);
    col += vec3(1.0, 0.92, 0.8) * exp(-d * 1.2) * 0.9;
  }
  // vignette
  col *= 1.0 - 0.35 * pow(length(uv - 0.5) * 1.1, 2.0);
  o = vec4(col, 1.0);
}`;

export class Visualizer {
  private gl: WebGL2RenderingContext | null;
  private prog: WebGLProgram | null = null;
  private tex: WebGLTexture | null = null;
  private data = new Uint8Array(WAVE * 3);
  private smooth = new Float32Array(BANDS);
  private peaks = new Float32Array(BANDS);
  private peakHold = new Float32Array(BANDS);
  private wave = new Float32Array(WAVE);
  private bass = 0;
  private uniforms: Record<string, WebGLUniformLocation | null> = {};
  private start = performance.now();
  mode: VizMode = "spectrum";
  /** Three gradient stops (low, mid, high), RGB 0..1. */
  palette = new Float32Array([0.95, 0.25, 0.06, 1.0, 0.48, 0.12, 1.0, 0.8, 0.35]);
  miniColors = ["#ff5a1f", "#ff7a2a"];
  showMini = true;
  enabled = true;

  constructor(private canvas: HTMLCanvasElement, private mini?: HTMLCanvasElement) {
    this.gl = canvas.getContext("webgl2", { antialias: false, premultipliedAlpha: false });
    if (this.gl) this.init(this.gl);
    else this.drawFallbackNotice();
    requestAnimationFrame(this.loop);
  }

  private init(gl: WebGL2RenderingContext) {
    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) || "shader error");
      return sh;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || "link error");
    this.prog = prog;
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "p");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    for (const u of ["u_data", "u_res", "u_time", "u_bass", "u_mode", "u_pal"]) this.uniforms[u] = gl.getUniformLocation(prog, u);
    this.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, WAVE, 3, 0, gl.RED, gl.UNSIGNED_BYTE, this.data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  }

  private drawFallbackNotice() {
    const ctx = this.canvas.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = "#8b929d";
    ctx.font = "13px sans-serif";
    ctx.fillText("WebGL2 is not available on this system", 16, 40);
  }

  /** Feed the latest analysis frame from the audio engine. */
  push(spectrum: number[], wave: number[]) {
    for (let i = 0; i < BANDS; i++) {
      const v = spectrum[i] ?? 0;
      // fast attack, smooth release
      this.smooth[i] = v > this.smooth[i] ? v * 0.7 + this.smooth[i] * 0.3 : this.smooth[i] * 0.86 + v * 0.14;
      if (this.smooth[i] >= this.peaks[i]) {
        this.peaks[i] = this.smooth[i];
        this.peakHold[i] = 18;
      }
    }
    for (let i = 0; i < WAVE; i++) this.wave[i] = wave[i] ?? 0;
    let b = 0;
    for (let i = 2; i < 10; i++) b += this.smooth[i];
    this.bass = this.bass * 0.7 + (b / 8) ** 2 * 0.3;
  }

  private loop = () => {
    requestAnimationFrame(this.loop);
    // peaks fall under gravity after a short hold
    for (let i = 0; i < BANDS; i++) {
      if (this.peakHold[i] > 0) this.peakHold[i]--;
      else this.peaks[i] = Math.max(this.smooth[i], this.peaks[i] - 0.012);
    }
    if (this.enabled) this.render();
    this.renderMini();
  };

  private resize(c: HTMLCanvasElement) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(c.clientWidth * dpr));
    const h = Math.max(1, Math.round(c.clientHeight * dpr));
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
  }

  private render() {
    const gl = this.gl;
    if (!gl || !this.prog) return;
    this.resize(this.canvas);
    if (this.canvas.clientWidth === 0) return;
    for (let i = 0; i < BANDS; i++) {
      this.data[i] = Math.round(this.smooth[i] * 255);
      this.data[WAVE + i] = Math.round(this.peaks[i] * 255);
    }
    for (let i = 0; i < WAVE; i++) this.data[WAVE * 2 + i] = Math.round((this.wave[i] * 0.5 + 0.5) * 255);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, WAVE, 3, gl.RED, gl.UNSIGNED_BYTE, this.data);
    gl.uniform1i(this.uniforms.u_data, 0);
    gl.uniform2f(this.uniforms.u_res, this.canvas.width, this.canvas.height);
    gl.uniform1f(this.uniforms.u_time, (performance.now() - this.start) / 1000);
    gl.uniform1f(this.uniforms.u_bass, Math.min(1, this.bass * 1.6));
    gl.uniform3fv(this.uniforms.u_pal, this.palette);
    gl.uniform1i(this.uniforms.u_mode, this.mode === "spectrum" ? 0 : this.mode === "radial" ? 1 : 2);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Small mirrored bar meter for the now-playing card. */
  private renderMini() {
    const c = this.mini;
    if (!c || c.clientWidth === 0 || !this.showMini) return;
    this.resize(c);
    const ctx = c.getContext("2d")!;
    const { width: w, height: h } = c;
    ctx.clearRect(0, 0, w, h);
    const bars = 24;
    const bw = w / bars;
    for (let i = 0; i < bars; i++) {
      const v = this.smooth[Math.floor(4 + i * 1.6)] ?? 0;
      const bh = Math.max(2, v * h * 0.95);
      ctx.fillStyle = this.miniColors[i % 2];
      ctx.globalAlpha = 0.55 + v * 0.45;
      ctx.fillRect(i * bw + bw * 0.3, (h - bh) / 2, bw * 0.4, bh);
    }
    ctx.globalAlpha = 1;
  }
}
