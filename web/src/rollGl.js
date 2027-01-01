// 胶片放映层（WebGL）：把轮盘里每件展品画进一块圆角画框里。
// 效果对照 siena.film 主页的 shader 链路：
//   画框内纵向视差（画面在框里慢移）→ 桶形畸变（bulge）→ 速度纵向拖影（7 抽头）
//   → 降饱和 / 提对比 / 暗角 → 逐帧随机颗粒（随 sin(time) 呼吸）。

import { acquireSlot } from './imageQueue'

const VERT = `
attribute vec2 a_pos;
uniform vec4 u_rect;
uniform vec2 u_res;
uniform vec2 u_tilt;
varying vec2 v_uv;
void main(){
  v_uv = a_pos;
  // 整张纸面绕中心倾斜，画面内部始终共面。
  vec2 centered = a_pos - .5;
  vec2 angle = u_tilt * vec2(.14, .10);
  float w = 1.0 + dot(centered * vec2(1., 1.5), sin(angle)) / 3.4;
  vec2 p = u_rect.xy + (.5 + centered * cos(angle) / w) * u_rect.zw;
  vec2 c = p / u_res * 2.0 - 1.0;
  gl_Position = vec4(c.x * w, -c.y * w, 0., w);
}`

const FRAG = `
precision highp float;
varying vec2 v_uv;
uniform sampler2D u_tex;
uniform vec2 u_texSize;
uniform vec4 u_rect;
uniform float u_time;
uniform float u_speed;
uniform float u_pan;
uniform float u_radius;
uniform float u_mode;
uniform float u_zoom;
uniform float u_sharp;
uniform vec2 u_dir;
uniform vec2 u_look;
uniform float u_print;

// 不带 sin 的整数哈希：避免大坐标下 sin 哈希出现规律性条纹（之前画面像蒙了一层细线）
float hash(vec2 p){
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
vec3 grab(vec2 uv){
  return texture2D(u_tex, clamp(uv, 0.002, 0.998)).rgb;
}
// 原图分辨率低于屏幕显示尺寸时的轻度反锐化掩模（unsharp mask）：
// 只在被放大时生效（u_sharp > 0，按放大倍数算强度），高分辨率原图不做任何处理
vec3 sharpSample(vec2 uv, float amt){
  vec3 c = grab(uv);
  if (amt <= 0.001) return c;
  vec2 t = 1.0 / max(u_texSize, vec2(1.0));
  vec3 n = grab(uv + vec2(t.x, 0.0)) + grab(uv - vec2(t.x, 0.0))
         + grab(uv + vec2(0.0, t.y)) + grab(uv - vec2(0.0, t.y));
  return clamp(c + (c * 4.0 - n) * (amt * 0.25), 0.0, 1.0);
}
// object-fit: cover 的 uv 映射，zoom 越大留出的视差余量越多
vec2 coverUv(vec2 uv, float zoom){
  float ta = u_texSize.x / max(u_texSize.y, 1.0);
  float fa = u_rect.z / max(u_rect.w, 1.0);
  vec2 f = vec2(1.0);
  if (fa > ta) { f.y = ta / fa; } else { f.x = fa / ta; }
  return (uv - 0.5) * f / zoom + 0.5;
}

float heightAt(vec2 p){
  return dot(grab(p), vec3(.299,.587,.114));
}
vec2 slope(vec2 uv, float radius){
  vec2 stepSize = radius / u_texSize;
  vec2 dx = vec2(stepSize.x, 0.);
  vec2 dy = vec2(0., stepSize.y);
  return vec2(heightAt(uv-dx)-heightAt(uv+dx), heightAt(uv-dy)-heightAt(uv+dy));
}
// 以原图的亮部和局部对比度选取发光点，避免大面积白底一起闪烁。
vec3 highlightGlow(vec2 uv, vec3 ink){
  vec2 d = vec2(.009, .006);
  vec3 nearby = .25 * (grab(uv+d) + grab(uv-d) + grab(uv+vec2(d.x,-d.y)) + grab(uv+vec2(-d.x,d.y)));
  vec3 luma = vec3(.299,.587,.114);
  float light = dot(ink,luma);
  float around = dot(nearby,luma);
  float bright = smoothstep(.52,.92,light);
  float detail = smoothstep(.025,.26,abs(light-around));
  float halo = smoothstep(.56,.91,around) * max(0.,around-light);
  // 两个不同速度的波峰经过亮部，让不同位置错开闪动。
  float phase = dot(uv,vec2(11.,16.)) + 2.2*sin(uv.x*16.-uv.y*12.);
  float pulse = .5+.5*sin(u_time*2.15+phase);
  float glint = pow(.5+.5*sin(u_time*3.1-phase*1.7),6.);
  float intensity = .14+.56*pulse*pulse+.30*glint;
  return intensity * (ink*bright*(.045+.26*detail) + nearby*halo*.52);
}

vec3 printColor(vec2 uv){
  vec3 ink = grab(uv);
  vec2 p = (uv-.5)*vec2(1.,1.5);
  float foil = smoothstep(.05,.31,ink.r-ink.b);
  float silver = (1.-foil)*smoothstep(.12,.84,ink.g);
  vec2 gradient = slope(uv,1.)*.32+slope(uv,3.)*.20+slope(uv,8.)*.12;
  vec3 normal = normalize(vec3(gradient,1.));
  vec3 light = normalize(vec3(vec2(-.28,-.42)+u_look*1.25-p*.55,1.));
  float relief = dot(normal,light)-light.z;
  vec3 color = ink*(1.+relief*.65+dot(p,u_look)*.09);
  vec2 reflected = p-u_look*vec2(.81,.66)+normal.xy*.6;
  float across = dot(reflected,vec2(.92,.39))+.21;
  float band = exp(-across*across*22.);
  float line = exp(-across*across*190.);
  float sheen = (band*.68+line*.32)*exp(-dot(reflected,reflected)*1.4);
  vec3 tint = mix(vec3(.74,.89,1.),vec3(1.,.87,.61),foil);
  vec3 halfDir = normalize(light+vec3(0.,0.,1.));
  float spec = pow(max(dot(normal,halfDir),0.),64.);
  return color + highlightGlow(uv, ink) + tint*(.027*band+sheen*(.045+.32*foil+.155*silver)+spec*(.023+.18*foil+.075*silver));
}

void main(){
  // 圆角画框（参考站用 mask_desk 蒙版裁出圆角，这里直接做圆角矩形 SDF）
  vec2 size = u_rect.zw;
  vec2 p = (v_uv - 0.5) * size;
  vec2 hs = size * 0.5;
  vec2 q = abs(p) - (hs - vec2(u_radius));
  float sd = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - u_radius;
  float edge = smoothstep(0.75, -0.75, sd);
  if (edge <= 0.002) discard;

  vec2 uv = v_uv;
  if (u_mode < 0.5) {
    // 轻微桶形畸变：越靠边越被往外推，中心鼓起
    vec2 d = uv - 0.5;
    float dist = length(d);
    float b = 1.0 - smoothstep(0.0, 0.95, dist);
    uv -= d * (b * b) * 0.085;
  }

  vec2 tuv = coverUv(uv, u_zoom);
  if (abs(u_dir.x) > 0.5) tuv.x -= u_pan;
  else tuv.y -= u_pan;

  float sp = clamp(u_speed, 0.0, 1.0);
  vec3 col;
  if (u_mode > 1.5) {
    // 海报屏的模糊底：两圈环形采样 + 降饱和压暗
    col = vec3(0.0);
    for (int i = 0; i < 10; i++) {
      float a = float(i) * 0.6283185;
      float r = (i < 5) ? 0.014 : 0.028;
      col += grab(tuv + vec2(cos(a), sin(a)) * r);
    }
    col /= 10.0;
    float l = dot(col, vec3(0.299, 0.587, 0.114));
    col = mix(vec3(l), col, 0.62) * 0.46;
  } else if (u_print > 0.5) {
    col = printColor(tuv);
  } else if (length(u_dir) > 0.5) {
    // 横向拖动：沿运动轴的方向性 motion blur + 身后两道衰减残影（重影）；
    // u_speed 为带符号速度（方向决定拖尾方向），u_dir 为运动轴单位向量
    float mag = clamp(abs(u_speed), 0.0, 1.0);
    vec2 back = -sign(u_speed) * u_dir;
    float maxShift = mag * 0.062;
    vec3 acc = grab(tuv) * 2.4;
    float ws = 2.4;
    for (int i = 1; i <= 9; i++) {
      float f = float(i) / 9.0;
      float w = 1.0 - 0.45 * f;
      acc += grab(tuv + back * (maxShift * f)) * w;
      ws += w;
    }
    col = acc / ws;
    float g = smoothstep(0.04, 0.55, mag);
    if (g > 0.001) {
      vec3 ghostA = grab(tuv + back * (maxShift * 1.5));
      vec3 ghostB = grab(tuv + back * (maxShift * 2.45));
      col = mix(col, (col * 1.2 + ghostA * 0.52 + ghostB * 0.32) / 2.04, g * 0.6);
    }
    float l = dot(col, vec3(0.299, 0.587, 0.114));
    col = mix(vec3(l), col, 0.84);
    col = max((col - 0.5) * 1.07 + 0.5, 0.0);
    if (u_mode < 0.5) {
      col *= 0.88;
      vec2 d2 = (v_uv - 0.5) * vec2(0.9, 1.0);
      float vig = smoothstep(0.72, 0.18, length(d2));
      col *= mix(0.34, 1.0, vig);
      col *= mix(0.5, 1.0, smoothstep(0.0, 0.3, v_uv.y));
      col *= mix(0.42, 1.0, smoothstep(0.0, 0.34, 1.0 - v_uv.y));
    }
  } else {
    // 不再做方向性拖影（速度模糊会把画面拉出一条条竖线）；
    // 运动时只保留一点点对称柔化，质感交给后面的胶片颗粒
    vec2 fuv = tuv;
    col = sharpSample(fuv, u_sharp);
    if (sp > 0.001) {
      float soft = sp * (u_mode > 0.5 ? 0.004 : 0.007);
      vec3 acc = col;
      acc += grab(fuv + vec2(soft, 0.0));
      acc += grab(fuv - vec2(soft, 0.0));
      acc += grab(fuv + vec2(0.0, soft));
      acc += grab(fuv - vec2(0.0, soft));
      col = acc / 5.0;
    }
    float l = dot(col, vec3(0.299, 0.587, 0.114));
    col = mix(vec3(l), col, 0.84);
    col = max((col - 0.5) * 1.07 + 0.5, 0.0);
    if (u_mode < 0.5) {
      col *= 0.88;
      // 径向暗角 + 上下渐变压暗，给前景文字留出对比
      vec2 d2 = (v_uv - 0.5) * vec2(0.9, 1.0);
      float vig = smoothstep(0.72, 0.18, length(d2));
      col *= mix(0.34, 1.0, vig);
      col *= mix(0.5, 1.0, smoothstep(0.0, 0.3, v_uv.y));
      col *= mix(0.42, 1.0, smoothstep(0.0, 0.34, 1.0 - v_uv.y));
    }
  }

  // 胶片颗粒：两档随机噪点（细颗粒 + 略粗颗粒），逐帧换图案，中间调更明显、纯黑纯白收一点
  float seed = floor(u_time * 24.0);
  vec2 px = gl_FragCoord.xy;
  float g1 = hash(px + vec2(seed * 37.0, seed * 17.0)) - 0.5;
  float g2 = hash(floor(px * 0.5) + vec2(seed * 53.0, seed * 13.0)) - 0.5;
  float lum = dot(col, vec3(0.299, 0.587, 0.114));
  float gW = 0.62 + 0.38 * (1.0 - abs(lum * 2.0 - 1.0));
  float gAmt = (u_mode > 1.5 ? 0.06 : 0.095) * (0.72 + 0.28 * sin(u_time * 1.7));
  col += mix(1.,.22,u_print) * (g1 * 0.8 + g2 * 0.55) * gAmt * gW;

  gl_FragColor = vec4(col * edge, edge);
}`

function compile(gl, type, src) {
  const sh = gl.createShader(type)
  gl.shaderSource(sh, src)
  gl.compileShader(sh)
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    if (import.meta.env && import.meta.env.DEV) {
      console.warn('[rollGl] shader', gl.getShaderInfoLog(sh))
    }
    gl.deleteShader(sh)
    return null
  }
  return sh
}

export function createRollGL(canvas) {
  let gl = null
  try {
    gl = canvas.getContext('webgl', {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
    })
  } catch {
    gl = null
  }
  if (!gl) return null

  const vs = compile(gl, gl.VERTEX_SHADER, VERT)
  const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG)
  if (!vs || !fs) return null
  const prog = gl.createProgram()
  gl.attachShader(prog, vs)
  gl.attachShader(prog, fs)
  gl.linkProgram(prog)
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    if (import.meta.env && import.meta.env.DEV) {
      console.warn('[rollGl] link', gl.getProgramInfoLog(prog))
    }
    return null
  }
  gl.deleteShader(vs)
  gl.deleteShader(fs)

  const aPos = gl.getAttribLocation(prog, 'a_pos')
  const U = (name) => gl.getUniformLocation(prog, name)
  const u = {
    res: U('u_res'),
    rect: U('u_rect'),
    tex: U('u_tex'),
    texSize: U('u_texSize'),
    time: U('u_time'),
    speed: U('u_speed'),
    pan: U('u_pan'),
    radius: U('u_radius'),
    mode: U('u_mode'),
    zoom: U('u_zoom'),
    sharp: U('u_sharp'),
    dir: U('u_dir'),
    look: U('u_look'),
    tilt: U('u_tilt'),
    print: U('u_print'),
  }

  const buf = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, buf)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW)

  let dead = false
  const cache = new Map()

  function getEntry(src) {
    let e = cache.get(src)
    if (e) return e
    e = { tex: null, w: 1, h: 1, ready: false, fail: false }
    cache.set(src, e)
    const run = async () => {
      // 和页面图片共用 8 槽限流：回滚动效一次预热几十张预览图时，不能把图片代理打满
      const release = await acquireSlot()
      if (dead || cache.get(src) !== e) { release(); return }
      try {
        const res = await fetch(src)
        if (!res.ok) throw new Error(`image ${res.status}`)
        const blob = await res.blob()
        let bmp
        if (typeof createImageBitmap === 'function') {
          bmp = await createImageBitmap(blob)
        } else {
          const url = URL.createObjectURL(blob)
          bmp = await new Promise((ok, no) => {
            const im = new Image()
            im.onload = () => { URL.revokeObjectURL(url); ok(im) }
            im.onerror = () => { URL.revokeObjectURL(url); no(new Error('decode')) }
            im.src = url
          })
        }
        if (dead || cache.get(src) !== e) {
          if (bmp && bmp.close) bmp.close()
          return
        }
        // 原图可能超过 GPU 最大纹理尺寸（如 6000px+）：先高质量等比缩到上限内，避免贴图上传失败
        const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 4096
        if (bmp.width > maxTex || bmp.height > maxTex) {
          const sc = Math.min(maxTex / bmp.width, maxTex / bmp.height)
          const tw = Math.max(1, Math.round(bmp.width * sc))
          const th = Math.max(1, Math.round(bmp.height * sc))
          let small = null
          if (typeof createImageBitmap === 'function') {
            try {
              small = await createImageBitmap(blob, { resizeWidth: tw, resizeHeight: th, resizeQuality: 'high' })
            } catch { small = null }
          }
          if (!small && typeof document !== 'undefined') {
            const cv = document.createElement('canvas')
            cv.width = tw
            cv.height = th
            const c2 = cv.getContext('2d')
            if (c2) {
              c2.imageSmoothingQuality = 'high'
              c2.drawImage(bmp, 0, 0, tw, th)
              small = cv
            }
          }
          if (small) {
            if (bmp.close) bmp.close()
            bmp = small
            if (dead || cache.get(src) !== e) {
              if (bmp.close) bmp.close()
              return
            }
          }
        }
        const tex = gl.createTexture()
        gl.bindTexture(gl.TEXTURE_2D, tex)
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bmp)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
        e.tex = tex
        e.w = bmp.width || 1
        e.h = bmp.height || 1
        e.ready = true
        if (bmp && bmp.close) bmp.close()
      } catch (err) {
        if (import.meta.env && import.meta.env.DEV) {
          console.warn('[rollGl] texture failed', src, err && err.message)
        }
        e.fail = true
      } finally {
        release()
      }
    }
    run()
    return e
  }

  return {
    resize(w, h) {
      canvas.width = Math.max(2, Math.round(w))
      canvas.height = Math.max(2, Math.round(h))
    },
    // 取纹理；未就绪时返回 entry（ready=false），加载完成后下次帧自然可用
    tex(src) {
      if (!src) return null
      return getEntry(src)
    },
    // 只保留当前屏附近的纹理，其余删除并允许之后重新加载
    prune(keep) {
      for (const [src, e] of cache) {
        if (keep.has(src)) continue
        if (e.tex) gl.deleteTexture(e.tex)
        cache.delete(src)
      }
    },
    draw(quads, { time, speed, dpr, dir }) {
      const W = canvas.width
      const Hh = canvas.height
      if (!W || !Hh) return
      gl.viewport(0, 0, W, Hh)
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      if (!quads.length) return
      gl.useProgram(prog)
      gl.bindBuffer(gl.ARRAY_BUFFER, buf)
      gl.enableVertexAttribArray(aPos)
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0)
      gl.disable(gl.BLEND)
      if (dir) {
        gl.enable(gl.BLEND)
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
      }
      gl.activeTexture(gl.TEXTURE0)
      gl.uniform1i(u.tex, 0)
      gl.uniform2f(u.res, W, Hh)
      gl.uniform1f(u.time, time)
      gl.uniform1f(u.speed, speed)
      if (u.dir) gl.uniform2f(u.dir, dir ? dir[0] : 0, dir ? dir[1] : 0)
      for (const q of quads) {
        const r = q.rect
        const zoom = q.zoom || 1.25
        // 计算纹理像素相对屏幕物理像素的放大倍数：只有原图被放大时才启用轻度锐化，
        // 高分辨率原图（缩小显示）保持原样；低分辨率老片原图也能明显改善“放大发糊”
        const fa = r.w / Math.max(r.h, 1)
        const ta = q.tex.w / Math.max(q.tex.h, 1)
        const fy = fa > ta ? ta / fa : 1
        const fx = fa > ta ? 1 : fa / ta
        const texPxX = (q.tex.w * fx) / zoom
        const texPxY = (q.tex.h * fy) / zoom
        const up = Math.max((r.w * dpr) / Math.max(texPxX, 1), (r.h * dpr) / Math.max(texPxY, 1))
        const sharp = Math.max(0, Math.min(0.45, (up - 1) * 0.55))
        gl.uniform4f(u.rect, r.x * dpr, (r.y + q.dy) * dpr, r.w * dpr, r.h * dpr)
        gl.uniform2f(u.texSize, q.tex.w, q.tex.h)
        gl.uniform1f(u.pan, q.pan || 0)
        gl.uniform1f(u.radius, (r.r || 0) * dpr)
        gl.uniform1f(u.mode, q.mode || 0)
        gl.uniform1f(u.zoom, zoom)
        gl.uniform1f(u.sharp, sharp)
        gl.bindTexture(gl.TEXTURE_2D, q.tex.tex)
        const x = q.look?.[0] || 0
        const y = q.look?.[1] || 0
        gl.uniform1f(u.print, q.look ? 1 : 0)
        gl.uniform2f(u.look, x, y)
        gl.uniform2f(u.tilt, q.tilt ? x : 0, q.tilt ? y : 0)
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
      }
    },
    dispose() {
      dead = true
      for (const [, e] of cache) {
        if (e.tex) gl.deleteTexture(e.tex)
      }
      cache.clear()
      const ext = gl.getExtension('WEBGL_lose_context')
      if (ext) ext.loseContext()
    },
  }
}
